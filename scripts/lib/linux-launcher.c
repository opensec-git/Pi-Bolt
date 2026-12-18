// Start the sibling Pi executable after queuing its startup pages. The generated
// ranges describe this package's executable. Errors in read-ahead are harmless.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/auxv.h>
#include <sys/stat.h>
#include <sys/uio.h>
#include <unistd.h>
#include "linux-hot-pages.h"

static void read_ahead(const char *target, const off_t (*table)[2], size_t count) {
    int fd = open(target, O_RDONLY | O_CLOEXEC);
    if (fd < 0)
        return;
    struct stat info;
    if (fstat(fd, &info) == 0 && info.st_size == trained_size) {
        // Queue async page-cache reads in 2 MiB chunks via Linux readahead(), falling back to posix_fadvise.
        const off_t piece = 2 * 1024 * 1024;
        int nowait_supported = 1;
        int readahead_supported = 1;
        for (size_t i = 0; i < count; i++) {
            const off_t start = table[i][0];
            const off_t len_total = table[i][1];
            const off_t end = start + len_total;
#ifdef RWF_NOWAIT
            // Warm-cache fast path: probe start & end bytes with RWF_NOWAIT.
            // If already resident in page cache, skip kernel readahead XArray scans.
            if (nowait_supported && len_total > 0) {
                char probe = 0;
                struct iovec iov = { .iov_base = &probe, .iov_len = 1 };
                ssize_t r1 = preadv2(fd, &iov, 1, start, RWF_NOWAIT);
                if (r1 < 0 && (errno == EOPNOTSUPP || errno == ENOSYS || errno == EINVAL)) {
                    nowait_supported = 0;
                } else if (r1 > 0) {
                    if (len_total <= 4096)
                        continue;
                    ssize_t r2 = preadv2(fd, &iov, 1, end - 1, RWF_NOWAIT);
                    if (r2 > 0) {
                        // Also sample midpoint for large ranges (> 256 KiB).
                        if (len_total <= 256 * 1024 || preadv2(fd, &iov, 1, start + (len_total >> 1), RWF_NOWAIT) > 0)
                            continue;
                    }
                }
            }
#else
            (void)nowait_supported;
#endif
            for (off_t at = start; at < end; at += piece) {
                off_t len = end - at < piece ? end - at : piece;
                if (readahead_supported) {
                    if (readahead(fd, at, (size_t)len) == 0)
                        continue;
                    if (errno == ENOSYS || errno == EINVAL)
                        readahead_supported = 0;
                    else
                        goto done;
                }
                if (posix_fadvise(fd, at, len, POSIX_FADV_WILLNEED) != 0)
                    goto done;
            }
        }
    }
done:
    close(fd);
}

static int is_headless_invocation(int argc, char **argv) {
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "--"))
            break;
        if (!strcmp(argv[i], "-p") || !strcmp(argv[i], "--print"))
            return 1;
        if (!strcmp(argv[i], "--mode") && i + 1 < argc) {
            const char *m = argv[i + 1];
            if (!strcmp(m, "rpc") || !strcmp(m, "json") || !strcmp(m, "text") || !strcmp(m, "acp") || !strcmp(m, "mcp"))
                return 1;
        }
    }
    return 0;
}

static int is_quick_flag(const char *arg) {
    return !strcmp(arg, "-v") || !strcmp(arg, "--version") || !strcmp(arg, "-h") || !strcmp(arg, "--help");
}

static int is_no_ext_flag(const char *arg) {
    return !strcmp(arg, "-ne") || !strcmp(arg, "--no-extensions");
}

static int is_quick_invocation(int argc, char **argv) {
    if (argc == 2 && is_quick_flag(argv[1]))
        return 1;
    if (argc == 3 &&
        ((is_quick_flag(argv[1]) && is_no_ext_flag(argv[2])) ||
         (is_no_ext_flag(argv[1]) && is_quick_flag(argv[2]))))
        return 1;
    return 0;
}

static int skip_read_ahead(int argc, char **argv) {
    const char *aot = getenv("BUN_AOT");
    if (aot && !strcmp(aot, "0"))
        return 1;
    return is_quick_invocation(argc, argv);
}

int main(int argc, char **argv) {
    char target[PATH_MAX];
    ssize_t length = readlink("/proc/self/exe", target, sizeof(target));
    if (length > 0 && (size_t)length < sizeof(target))
        target[length] = '\0';
    else {
        const char *self = (const char *)getauxval(AT_EXECFN);
        if (!self || !realpath(self, target)) {
            perror("pi-start: cannot locate executable");
            return 127;
        }
    }
    char *name = strrchr(target, '/');
    if (!name || (size_t)(name - target) + sizeof("/pi") > sizeof(target))
        return 127;
    strcpy(name, "/pi");
    if (!skip_read_ahead(argc, argv)) {
        if (is_headless_invocation(argc, argv))
            read_ahead(target, headless_ranges, sizeof(headless_ranges) / sizeof(headless_ranges[0]));
        else
            read_ahead(target, ranges, sizeof(ranges) / sizeof(ranges[0]));
    }
    if (!is_quick_invocation(argc, argv)) {
        // Align Bun's HTTP keep-alive & request concurrency defaults for multi-turn / multi-subagent workloads
        // without overriding user-configured env vars or touching libc/rlimit settings inherited by child tools.
        setenv("BUN_CONFIG_HTTP_KEEPALIVE_TIMEOUT", "60", 0);
        setenv("BUN_CONFIG_MAX_HTTP_REQUESTS", "512", 0);
    }
    argv[0] = target;
    execv(target, argv);
    perror("pi-start: cannot start pi");
    return 127;
}
