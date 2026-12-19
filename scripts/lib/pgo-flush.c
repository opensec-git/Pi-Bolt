// LD_PRELOAD for the runtime's profile-guided optimization training (scripts/train-runtime-pgo.sh): the runtime ends with
// quick_exit(), which skips the atexit handler that writes the profile; this quick_exit() runs exit() once instead, and the
// handlers that a second call would run again are skipped.
#define _GNU_SOURCE
#include <stdatomic.h>
#include <stdlib.h>
#include <sys/syscall.h>
#include <unistd.h>

static atomic_int exiting = 0;

void quick_exit(int status)
{
    if (!atomic_exchange(&exiting, 1))
        exit(status);
    syscall(SYS_exit_group, status);
    __builtin_unreachable();
}
