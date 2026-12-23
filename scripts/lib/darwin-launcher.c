// The `pi` of a macOS build: starts `pi-bin`, the Pi-Bolt executable beside it, in this same process, at its linked address.
//
// An executable with a static heap must run where it was linked to be (docs/ARCHITECTURE.md, "The macOS ARM64 port"). Started
// directly, it starts again itself, once dyld has loaded it and its libraries; from here it is started that way at once, which
// saves dyld's work on the first start (about a millisecond and a half). Without this launcher it works all the same.
//
// macOS passes how pi-bin was started on to everything it starts. So first it forks the helper that starts pi-bin's programs
// with the system's own process setup (darwin-spawn.h), and tells pi-bin where it is.
// Built by scripts/build-pi.sh: clang -O2 -mmacosx-version-min=13.0 darwin-launcher.c darwin-spawn-helper.c -o pi
#ifndef PIBOLT_NO_STATIC_HEAP
#include "darwin-spawn.h"
#endif

#include <errno.h>
#include <fcntl.h>
#include <libgen.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

extern char** environ;

static int isHeadlessInvocation(int argc, char** argv)
{
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "--"))
            break;
        if (!strcmp(argv[i], "-p") || !strcmp(argv[i], "--print"))
            return 1;
        if (!strcmp(argv[i], "--mode") && i + 1 < argc) {
            const char* m = argv[i + 1];
            if (!strcmp(m, "rpc") || !strcmp(m, "json") || !strcmp(m, "text") || !strcmp(m, "acp") || !strcmp(m, "mcp"))
                return 1;
        }
    }
    return 0;
}

// A start with pi-bin not in memory (after a restart, an update, or when memory was short) reads some 50 MB of it, page by
// page as each is first touched: 180 ms rather than 30. pi-bin.hot / pi-bin.headless.hot, beside it (scripts/lib/darwin_hot_pages.py,
// at build time), list the parts of pi-bin that a start reads; asking for them all at once, before pi-bin starts, has the disk
// read them while dyld and the engine start: 65 ms. When the sampled pages of a run are already resident (mincore), skip
// F_RDADVISE to avoid kernel advisory overhead on warm starts. Only advice: a list that is missing, malformed or for another
// pi-bin (its first line is pi-bin's size) changes nothing.
//     pi-bin.hot:  <size of pi-bin>\n  then  <offset> <length>\n  for each run of pages, at most 4096 of them
static void readAhead(const char* target, const char* directory, int headless)
{
    char path[PATH_MAX];
    FILE* list = NULL;
    int headlessRet = headless ? snprintf(path, sizeof(path), "%s/pi-bin.headless.hot", directory) : -1;
    if (headless && headlessRet > 0 && headlessRet < (int)sizeof(path))
        list = fopen(path, "re");
    if (!list) {
        int hotRet = snprintf(path, sizeof(path), "%s/pi-bin.hot", directory);
        if (hotRet <= 0 || hotRet >= (int)sizeof(path))
            return;
        list = fopen(path, "re");
    }
    if (!list)
        return;
    int binary = open(target, O_RDONLY | O_CLOEXEC);
    struct stat info;
    long long size, offset, length;
    if (binary >= 0 && !fstat(binary, &info) && fscanf(list, "%lld", &size) == 1 && size == (long long)info.st_size && size > 0) {
        long long offsets[4096];
        long long counts[4096];
        int nruns = 0;
        while (nruns < 4096 && fscanf(list, "%lld %lld", &offset, &length) == 2) {
            if (offset < 0 || length <= 0 || offset >= size)
                break;
            offsets[nruns] = offset;
            counts[nruns] = length < size - offset ? length : size - offset;
            nruns++;
        }
        if (nruns > 0) {
            long long pageSize = getpagesize();
            if (pageSize <= 0)
                pageSize = 16384;
            // Per-run residency check (first, middle, and last page of each run) via a single read-only mmap
            // so warm starts skip F_RDADVISE while partial evictions or headless->TUI transitions still read-ahead
            // the non-resident runs.
            char* mapped = (char*)mmap(NULL, (size_t)size, PROT_READ, MAP_SHARED, binary, 0);
            for (int r = 0; r < nruns; r++) {
                int runWarm = 0;
                if (mapped != MAP_FAILED) {
                    long long firstOff = offsets[r] & ~(pageSize - 1);
                    long long lastOff = (offsets[r] + counts[r] - 1) & ~(pageSize - 1);
                    char vec = 0;
                    if (mincore(mapped + firstOff, (size_t)pageSize, &vec) == 0 && (vec & 1)) {
                        runWarm = 1;
                        if (lastOff > firstOff) {
                            vec = 0;
                            if (mincore(mapped + lastOff, (size_t)pageSize, &vec) != 0 || !(vec & 1))
                                runWarm = 0;
                        }
                        if (runWarm && counts[r] > 256 * 1024) {
                            long long midOff = (offsets[r] + (counts[r] >> 1)) & ~(pageSize - 1);
                            if (midOff > firstOff && midOff < lastOff) {
                                vec = 0;
                                if (mincore(mapped + midOff, (size_t)pageSize, &vec) != 0 || !(vec & 1))
                                    runWarm = 0;
                            }
                        }
                    }
                }
                if (!runWarm) {
                    struct radvisory advice = { (off_t)offsets[r], (int)(counts[r] < (1 << 30) ? counts[r] : 1 << 30) };
                    fcntl(binary, F_RDADVISE, &advice);
                }
            }
            if (mapped != MAP_FAILED)
                munmap(mapped, (size_t)size);
        }
    }
    if (binary >= 0)
        close(binary);
    fclose(list);
}

int main(int argc, char** argv)
{
    char self[PATH_MAX];
    uint32_t size = sizeof(self);
    char resolved[PATH_MAX];
    if (_NSGetExecutablePath(self, &size) || !realpath(self, resolved)) {
        fprintf(stderr, "pi: cannot tell where this executable is\n");
        return 127;
    }
    char directory[PATH_MAX];
    strlcpy(directory, dirname(resolved), sizeof(directory));
    char target[PATH_MAX];
    if (snprintf(target, sizeof(target), "%s/pi-bin", directory) >= (int)sizeof(target)) {
        fprintf(stderr, "pi: the path of this executable is too long\n");
        return 127;
    }

    const char* aot = getenv("BUN_AOT");
    if (aot && !strcmp(aot, "0")) {
        unsetenv("BUN_INTERNAL_STATIC_HEAP_AT_LINKED_ADDRESS");
        execv(target, argv);
        fprintf(stderr, "pi: cannot start %s: %s\n", target, strerror(errno));
        return 127;
    }

    int isVersion = argc == 2 && (!strcmp(argv[1], "--version") || !strcmp(argv[1], "-v"));
    int isHelp = argc == 2 && (!strcmp(argv[1], "--help") || !strcmp(argv[1], "-h"));
    int isHelpNoExt = argc == 3 &&
        (((!strcmp(argv[1], "--help") || !strcmp(argv[1], "-h")) && (!strcmp(argv[2], "--no-extensions") || !strcmp(argv[2], "-ne"))) ||
         ((!strcmp(argv[2], "--help") || !strcmp(argv[2], "-h")) && (!strcmp(argv[1], "--no-extensions") || !strcmp(argv[1], "-ne"))));
    if (!isVersion && !isHelp && !isHelpNoExt)
        readAhead(target, directory, isHeadlessInvocation(argc, argv));

    // HTTP keep-alive for multi-turn and multi-subagent sessions, as pi-start does on Linux (linux-launcher.c): a connection
    // to the model's API is kept for 60 s instead of Bun's 4, so a tool call longer than 4 s does not cost the next request a
    // new TLS connection. What the user set is kept.
    if (!isVersion && !isHelp && !isHelpNoExt) {
        setenv("BUN_CONFIG_HTTP_KEEPALIVE_TIMEOUT", "60", 0);
        setenv("BUN_CONFIG_MAX_HTTP_REQUESTS", "512", 0);
    }

#ifndef PIBOLT_NO_STATIC_HEAP
    char proxy[PATH_MAX];
    int helper = -1;
    // Only skip the spawn helper when pi-bin will exit without loading extensions or spawning tools.
    if (!isVersion && !isHelpNoExt && snprintf(proxy, sizeof(proxy), "%s/pi-spawn", directory) < (int)sizeof(proxy) && !access(proxy, X_OK))
        helper = pibolt_spawn_helper_start();
    if (helper >= 0) {
        char value[sizeof(proxy) + 32];
        snprintf(value, sizeof(value), "%d:%d:%s", (int)getpid(), helper, proxy);
        setenv(PIBOLT_SPAWN_HELPER_ENV, value, 1);
    }

    // What pi-bin's own start at its linked address looks for (c-bindings.cpp in Bun): it is started that way already.
    setenv("BUN_INTERNAL_STATIC_HEAP_AT_LINKED_ADDRESS", "1", 1);
    posix_spawnattr_t attributes;
    if (!posix_spawnattr_init(&attributes)) {
        const short linkedAddress = 0x100; // (a private posix_spawn flag: no slide for the main executable)
        posix_spawnattr_setflags(&attributes, linkedAddress | POSIX_SPAWN_SETEXEC);
        posix_spawn(NULL, target, NULL, &attributes, argv, environ);
    }
    // Not started that way: as it is (it then starts again itself, if it can).
    unsetenv("BUN_INTERNAL_STATIC_HEAP_AT_LINKED_ADDRESS");
#endif
    execv(target, argv);
    fprintf(stderr, "pi: cannot start %s: %s\n", target, strerror(errno));
    return 127;
}
