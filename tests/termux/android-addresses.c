// For tests/termux/run.sh: leaves a program only the 512 GB of addresses a process has on Android (39-bit), on a kernel that gives
// 256 TB. Loaded with LD_PRELOAD, before the program's own code runs: it maps every free address above, without access, so that
// the kernel finds none there for what the program maps (the program's loader and libraries, and its stack, are already above).
//   cc -shared -fPIC -O2 -o android-addresses.so android-addresses.c
#define _GNU_SOURCE
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

#ifndef MAP_FIXED_NOREPLACE
#define MAP_FIXED_NOREPLACE 0x100000
#endif

static const uint64_t limit = 1ull << 39;
static const uint64_t top = 1ull << 48;
static const uint64_t stackGuard = 1 << 20;

static void take(uint64_t from, uint64_t to)
{
    if (from < limit)
        from = limit;
    if (from >= to)
        return;
    void* taken = mmap((void*)from, to - from, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE | MAP_FIXED_NOREPLACE, -1, 0);
    if (taken != (void*)from) {
        fprintf(stderr, "android-addresses: %#llx-%#llx could not be taken\n", (unsigned long long)from, (unsigned long long)to);
        _exit(3);
    }
}

// The stack grows down into addresses that are about to be taken: 6 of its 8 MB are made now.
static __attribute__((noinline)) void growStack(void)
{
    volatile char pages[6 << 20];
    for (size_t i = sizeof(pages); i >= 4096; i -= 4096)
        pages[i - 1] = 0;
}

static __attribute__((constructor)) void leaveAndroidsAddresses(void)
{
    static char maps[1 << 18];
    size_t size = 0;
    ssize_t got;
    growStack();
    int file = open("/proc/self/maps", O_RDONLY | O_CLOEXEC);
    while (file >= 0 && (got = read(file, maps + size, sizeof(maps) - 1 - size)) > 0)
        size += got;
    close(file);
    uint64_t end = 0;
    for (char* line = maps; line && *line; line = strchr(line, '\n'), line = line ? line + 1 : line) {
        unsigned long long start, stop;
        if (sscanf(line, "%llx-%llx", &start, &stop) != 2)
            continue;
        char* newline = strchr(line, '\n');
        int isStack = newline && newline - line > 7 && !memcmp(newline - 7, "[stack]", 7);
        take(end, isStack ? start - stackGuard : start);
        end = stop;
    }
    take(end, top);
    // What is mapped from here on is below the limit, or this has not done its work.
    void* probe = mmap(NULL, 1 << 21, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
    if (probe == MAP_FAILED || (uint64_t)probe >= limit) {
        fprintf(stderr, "android-addresses: the kernel still gives addresses above 512 GB (%p)\n", probe);
        _exit(3);
    }
    munmap(probe, 1 << 21);
}
