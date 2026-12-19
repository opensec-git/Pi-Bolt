// The helper that starts the programs Pi starts on macOS, so that they get the system's own process setup (darwin-spawn.h). The launcher forks it
// before it starts pi-bin at its linked address, so the helper keeps the usual setup, and so does every process the helper starts. It lives as
// long as pi-bin does, and then until the last program it started has exited.
//
// One process serves every request, from one kqueue: it reads a request as it comes, starts the program with posix_spawn (a
// fork per program cost about as much as the program's own start), tells pi-spawn (and pi-bin, for a pi-spawn --ready) when it
// has exited, and kills it if its pi-spawn is gone first. Nothing in it waits for one pi-spawn while another needs it.
#include "darwin-spawn.h"

#include <errno.h>
#include <fcntl.h>
#include <libproc.h>
#include <mach/mach_time.h>
#include <signal.h>
#include <spawn.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>
#include <sys/event.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

static void writeFully(int stream, const void* data, size_t size)
{
    const char* at = (const char*)data;
    while (size) {
        ssize_t wrote = write(stream, at, size);
        if (wrote < 0 && errno == EINTR)
            continue;
        if (wrote <= 0)
            return;
        at += wrote;
        size -= (size_t)wrote;
    }
}

static void reply(int stream, int kind, int value)
{
    struct pibolt_spawn_reply message = { kind, value };
    writeFully(stream, &message, sizeof(message));
}

static void closeDescriptors(int* fds, int count)
{
    for (int i = 0; i < count; i++)
        close(fds[i]);
}

// What a request is waiting for.
enum phase {
    HEADER, // version 2: struct pibolt_spawn_request on the control socket, with the files
    TARGETS, // version 2: its targets
    PARAMS, // struct pibolt_spawn_params
    STRINGS, // the path, the arguments and the environment
    RUNNING, // the program has started
    EXITED, // the program has exited and pi-spawn was told: its pid is kept until pi-spawn is gone
};

struct job {
    unsigned version;
    int stream; // to pi-spawn
    int control; // version 2: to pi-bin; otherwise -1
    int directory;
    int count;
    int fds[PIBOLT_SPAWN_MAX_FDS];
    struct pibolt_spawn_request request;
    struct pibolt_spawn_params params;
    char* strings;
    size_t have, need; // bytes of the current part
    enum phase phase;
    pid_t pid;
    int standInGone; // pi-spawn's stream has ended
    int received; // version 2: files that came with the header (the directory first)
    uint32_t umask; // version 2: pi-spawn's
    int dead; // freed at the end of the kqueue batch it ended in, whose other events may name it
    struct job* nextDead;
};

static int queue = -1;
static int live; // jobs not yet done
static struct job* deadJobs;

static void exitedJob(struct job* job);

static void watch(int ident, short filter, unsigned flags, struct job* job)
{
    struct kevent change;
    EV_SET(&change, ident, filter, flags, filter == EVFILT_PROC ? NOTE_EXIT : 0, 0, job);
    kevent(queue, &change, 1, NULL, 0, NULL);
}

static void freeJob(struct job* job)
{
    if (job->stream >= 0)
        close(job->stream); // (Closing a descriptor removes its kqueue filters.)
    if (job->control >= 0)
        close(job->control);
    if (job->directory >= 0)
        close(job->directory);
    closeDescriptors(job->fds, job->count);
    free(job->strings);
    job->stream = job->control = job->directory = -1;
    job->count = 0;
    job->strings = NULL;
    job->dead = 1;
    job->nextDead = deadJobs;
    deadJobs = job;
    live--;
}

static struct job* newJob(unsigned version, int stream, int control)
{
    struct job* job = calloc(1, sizeof(*job));
    if (!job)
        return NULL;
    job->version = version;
    job->stream = stream;
    job->control = control;
    job->directory = -1;
    job->pid = -1;
    live++;
    return job;
}

// Tells whoever asked that the program was not started; the job is done.
static void refuse(struct job* job, int kind, int value)
{
    reply(job->control >= 0 ? job->control : job->stream, kind, value);
    freeJob(job);
}

// Splits `size` bytes of NUL-terminated strings into a NULL-terminated array of `count` of them.
static char** splitStrings(char* strings, size_t size, uint32_t count)
{
    char** array = calloc((size_t)count + 1, sizeof(char*));
    if (!array)
        return NULL;
    size_t at = 0;
    for (uint32_t i = 0; i < count; i++) {
        if (at >= size)
            goto bad;
        array[i] = strings + at;
        char* end = memchr(strings + at, 0, size - at);
        if (!end)
            goto bad;
        at = (size_t)(end - strings) + 1;
    }
    if (at == size)
        return array;
bad:
    free(array);
    return NULL;
}

// The limits the program gets, in the process that starts it (a child of the helper: see start()).
static void setLimits(const struct pibolt_spawn_params* params)
{
    for (int resource = 0; resource < PIBOLT_SPAWN_RLIMITS; resource++) {
        struct rlimit limit = { (rlim_t)params->rlimits[resource][0], (rlim_t)params->rlimits[resource][1] };
        setrlimit(resource, &limit);
    }
}

// Whether the program's limits can be set here and set back: only soft limits that differ, up to the hard ones. Otherwise
// (pi-bin lowered a hard limit since the helper started) a child of the helper starts the program in its own place.
static int limitsReversible(const struct pibolt_spawn_params* params, struct rlimit* saved)
{
    for (int resource = 0; resource < PIBOLT_SPAWN_RLIMITS; resource++) {
        if (getrlimit(resource, &saved[resource]))
            return 0;
        if ((rlim_t)params->rlimits[resource][1] != saved[resource].rlim_max)
            return 0;
        if ((rlim_t)params->rlimits[resource][0] > saved[resource].rlim_max)
            return 0;
    }
    return 1;
}

// posix_spawn in a child of the helper that has the program's limits, in place of that child (POSIX_SPAWN_SETEXEC), so that the
// program is still the helper's child. Returns posix_spawn's error, or 0 with *pid set.
static int spawnInChild(pid_t* pid, const char* path, posix_spawn_file_actions_t* actions, posix_spawnattr_t* attributes,
    short flags, char** argv, char** envp, const struct pibolt_spawn_params* params)
{
    int pipe_[2];
    if (pipe(pipe_))
        return errno;
    fcntl(pipe_[0], F_SETFD, FD_CLOEXEC);
    fcntl(pipe_[1], F_SETFD, FD_CLOEXEC);
    pid_t child = fork();
    if (child < 0) {
        int error = errno;
        close(pipe_[0]);
        close(pipe_[1]);
        return error;
    }
    if (child == 0) {
        setLimits(params);
        posix_spawnattr_setflags(attributes, flags | POSIX_SPAWN_SETEXEC);
        int error = posix_spawn(NULL, path, actions, attributes, argv, envp);
        write(pipe_[1], &error, sizeof(error));
        _exit(127);
    }
    close(pipe_[1]);
    int error = 0;
    ssize_t got;
    while ((got = read(pipe_[0], &error, sizeof(error))) < 0 && errno == EINTR) { }
    close(pipe_[0]);
    if (got == sizeof(error)) {
        while (waitpid(child, NULL, 0) < 0 && errno == EINTR) { }
        return error ? error : ECHILD;
    }
    *pid = child;
    return 0;
}

// Starts the program of a job whose request is complete.
static void start(struct job* job)
{
    struct pibolt_spawn_params* params = &job->params;
    char* path = job->strings;
    char* arguments = path + params->path_len;
    char* environment = arguments + params->argv_len;
    if (!params->path_len || path[params->path_len - 1] || !params->argc)
        return refuse(job, PIBOLT_SPAWN_UNAVAILABLE, 0);
    char** argv = splitStrings(arguments, params->argv_len, params->argc);
    char** envp = splitStrings(environment, params->envp_len, params->envc);
    if (!argv || !envp) {
        free(argv);
        free(envp);
        return refuse(job, PIBOLT_SPAWN_UNAVAILABLE, 0);
    }

    // posix_spawn's dup2s run in order: no file may sit where an earlier one goes.
    int highest = 2;
    for (int i = 0; i < job->count; i++)
        highest = job->request.targets[i] > highest ? job->request.targets[i] : highest;
    int failed = 0;
    for (int i = 0; i < job->count && !failed; i++) {
        if (job->fds[i] > highest)
            continue;
        int moved = fcntl(job->fds[i], F_DUPFD_CLOEXEC, highest + 1);
        failed = moved < 0;
        if (!failed) {
            close(job->fds[i]);
            job->fds[i] = moved;
        }
    }

    posix_spawn_file_actions_t actions;
    posix_spawnattr_t attributes;
    if (failed || posix_spawn_file_actions_init(&actions)) {
        free(argv);
        free(envp);
        return refuse(job, PIBOLT_SPAWN_UNAVAILABLE, 0);
    }
    if (posix_spawnattr_init(&attributes)) {
        posix_spawn_file_actions_destroy(&actions);
        free(argv);
        free(envp);
        return refuse(job, PIBOLT_SPAWN_UNAVAILABLE, 0);
    }
    failed = posix_spawn_file_actions_addfchdir_np(&actions, job->directory);
    for (int i = 0; i < job->count && !failed; i++)
        failed = posix_spawn_file_actions_adddup2(&actions, job->fds[i], job->request.targets[i]);

    // The program gets pi-spawn's signal mask, and what pi-spawn ignored it ignores (the helper ignores the same while it
    // starts it, and the rest are reset). Not SIGCHLD: the program's own children are for it to wait for.
    sigset_t reset, blocked;
    sigemptyset(&reset);
    sigemptyset(&blocked);
    struct sigaction ignore = { .sa_handler = SIG_IGN };
    struct sigaction saved[NSIG];
    uint32_t changed = 0;
    for (int signal = 1; signal < NSIG; signal++) {
        if (params->blocked_signals & (1u << signal))
            sigaddset(&blocked, signal);
        if (signal == SIGKILL || signal == SIGSTOP)
            continue;
        if ((params->ignored_signals & (1u << signal)) && signal != SIGCHLD) {
            if (!sigaction(signal, &ignore, &saved[signal]))
                changed |= 1u << signal;
        } else
            sigaddset(&reset, signal);
    }
    short flags = POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK;
    if (params->mode == PIBOLT_SPAWN_NEW_SESSION)
        flags |= POSIX_SPAWN_SETSID;
    else {
        flags |= POSIX_SPAWN_SETPGROUP;
        posix_spawnattr_setpgroup(&attributes, params->mode == PIBOLT_SPAWN_SHARE_GROUP ? params->pgid : 0);
    }
    failed = failed || posix_spawnattr_setflags(&attributes, flags) || posix_spawnattr_setsigdefault(&attributes, &reset)
        || posix_spawnattr_setsigmask(&attributes, &blocked);

    pid_t pid = -1;
    int error = 0;
    if (!failed) {
        mode_t mask = umask((mode_t)(job->version == PIBOLT_SPAWN_VERSION_READY ? job->umask : params->umask));
        struct rlimit limits[PIBOLT_SPAWN_RLIMITS];
        if (limitsReversible(params, limits)) {
            uint32_t lowered = 0;
            for (int resource = 0; resource < PIBOLT_SPAWN_RLIMITS; resource++) {
                if ((rlim_t)params->rlimits[resource][0] == limits[resource].rlim_cur)
                    continue;
                struct rlimit limit = { (rlim_t)params->rlimits[resource][0], limits[resource].rlim_max };
                if (!setrlimit(resource, &limit))
                    lowered |= 1u << resource;
            }
            error = posix_spawn(&pid, path, &actions, &attributes, argv, envp);
            for (int resource = 0; resource < PIBOLT_SPAWN_RLIMITS; resource++) {
                if (lowered & (1u << resource))
                    setrlimit(resource, &limits[resource]);
            }
        } else
            error = spawnInChild(&pid, path, &actions, &attributes, flags, argv, envp, params);
        umask(mask);
    }
    for (int signal = 1; signal < NSIG; signal++) {
        if (changed & (1u << signal))
            sigaction(signal, &saved[signal], NULL);
    }
    posix_spawn_file_actions_destroy(&actions);
    posix_spawnattr_destroy(&attributes);
    free(argv);
    free(envp);
    free(job->strings);
    job->strings = NULL;
    closeDescriptors(job->fds, job->count);
    job->count = 0;
    close(job->directory);
    job->directory = -1;

    if (failed)
        return refuse(job, PIBOLT_SPAWN_UNAVAILABLE, 0);
    if (error == EPERM && params->mode == PIBOLT_SPAWN_SHARE_GROUP) {
        // Not allowed into pi-bin's process group: pi-spawn starts the program itself, where it belongs (version 1), or
        // pi-bin starts it another way (version 2).
        return refuse(job, PIBOLT_SPAWN_UNAVAILABLE, 0);
    }
    if (error)
        return refuse(job, PIBOLT_SPAWN_FAILED, error);
    job->pid = pid;
    job->phase = RUNNING;
    if (job->control >= 0)
        reply(job->control, PIBOLT_SPAWN_STARTED, pid);
    reply(job->stream, PIBOLT_SPAWN_STARTED, pid);

    struct kevent change, receipt = { 0 };
    EV_SET(&change, pid, EVFILT_PROC, EV_ADD | EV_ONESHOT | EV_RECEIPT, NOTE_EXIT, 0, job);
    if (kevent(queue, &change, 1, &receipt, 1, NULL) != 1 || receipt.data) {
        // An exited child cannot be watched (ESRCH): it is done with now. Anything else: it is not left unwatched.
        if (receipt.data != ESRCH)
            kill(pid, SIGKILL);
        exitedJob(job);
    }
}

// The program has exited: what it used and how it ended go to pi-bin (version 2) and to pi-spawn. Its pid stays taken until
// pi-spawn has exited (pi-bin may signal the pid until it learns that).
static void exitedJob(struct job* job)
{
    siginfo_t info = { 0 };
    while (waitid(P_PID, (id_t)job->pid, &info, WEXITED | WNOWAIT) < 0 && errno == EINTR) { }
    int status = info.si_code == CLD_EXITED ? (info.si_status & 0xff) << 8 : (info.si_status & 0x7f) | (info.si_code == CLD_DUMPED ? 0x80 : 0);
    // (Read from the program's zombie, which WNOWAIT kept.)
    struct pibolt_spawn_usage usage = { 0 };
    struct rusage_info_v4 used;
    if (!proc_pid_rusage(job->pid, RUSAGE_INFO_V4, (rusage_info_t*)&used)) {
        mach_timebase_info_data_t base;
        mach_timebase_info(&base);
        usage.user_microseconds = (int64_t)(used.ri_user_time * base.numer / base.denom / 1000);
        usage.system_microseconds = (int64_t)(used.ri_system_time * base.numer / base.denom / 1000);
        usage.max_resident_bytes = (int64_t)used.ri_lifetime_max_phys_footprint;
        usage.page_ins = (int64_t)used.ri_pageins;
    }
    job->phase = EXITED;
    if (job->standInGone) {
        while (waitpid(job->pid, NULL, 0) < 0 && errno == EINTR) { }
        return freeJob(job);
    }
    if (job->control >= 0) {
        // pi-bin reads it once pi-spawn has exited, so it is there first.
        reply(job->control, PIBOLT_SPAWN_USAGE, 0);
        writeFully(job->control, &usage, sizeof(usage));
        close(job->control);
        job->control = -1;
        reply(job->stream, PIBOLT_SPAWN_EXITED, status);
    } else {
        reply(job->stream, PIBOLT_SPAWN_EXITED, status);
        reply(job->stream, PIBOLT_SPAWN_USAGE, 0);
        writeFully(job->stream, &usage, sizeof(usage));
    }
}

// Reads what has come of the current part; returns -1 if the peer is gone, 1 when the part is complete, else 0.
static int receive(int fd, void* into, struct job* job)
{
    while (job->have < job->need) {
        ssize_t got = recv(fd, (char*)into + job->have, job->need - job->have, MSG_DONTWAIT);
        if (got < 0 && errno == EINTR)
            continue;
        if (got < 0 && errno == EAGAIN)
            return 0;
        if (got <= 0)
            return -1;
        job->have += (size_t)got;
    }
    return 1;
}

static void nextPart(struct job* job, enum phase phase, size_t need)
{
    job->phase = phase;
    job->have = 0;
    job->need = need;
}

// The header of a version-2 request, with its files (the directory, then the program's); -1: the request is not valid, or
// pi-bin is gone.
static int receiveHeader(struct job* job)
{
    union {
        struct cmsghdr header;
        char space[CMSG_SPACE(1024 * sizeof(int))];
    } control;
    size_t size = offsetof(struct pibolt_spawn_request, targets);
    struct iovec vector = { (char*)&job->request + job->have, size - job->have };
    struct msghdr message = { .msg_iov = &vector, .msg_iovlen = 1, .msg_control = &control, .msg_controllen = sizeof(control) };
    ssize_t got;
    while ((got = recvmsg(job->control, &message, MSG_DONTWAIT)) < 0 && errno == EINTR) { }
    if (got < 0 && errno == EAGAIN)
        return 0;
    if (got <= 0)
        return -1;
    int excess = !!(message.msg_flags & MSG_CTRUNC);
    for (struct cmsghdr* header = CMSG_FIRSTHDR(&message); header; header = CMSG_NXTHDR(&message, header)) {
        if (header->cmsg_level != SOL_SOCKET || header->cmsg_type != SCM_RIGHTS)
            continue;
        int n = (int)((header->cmsg_len - CMSG_LEN(0)) / sizeof(int));
        for (int i = 0; i < n; i++) {
            int fd;
            memcpy(&fd, CMSG_DATA(header) + i * sizeof(int), sizeof(int));
            if (!job->received++ && job->directory < 0)
                job->directory = fd;
            else if (job->count < PIBOLT_SPAWN_MAX_FDS)
                job->fds[job->count++] = fd;
            else {
                close(fd);
                excess = 1;
            }
        }
    }
    job->have += (size_t)got;
    if (excess || job->directory < 0)
        return -1;
    if (job->have < size)
        return 0;
    if (job->request.magic != PIBOLT_SPAWN_MAGIC || job->request.version != PIBOLT_SPAWN_VERSION_READY || job->request.nfds < 0
        || job->request.nfds > PIBOLT_SPAWN_MAX_FDS || job->request.nfds != job->count)
        return -1;
    return 1;
}

// Something to read on a job's control socket (version 2: from pi-bin) or pi-spawn's stream.
static void readable(struct job* job, int fd, int ended)
{
    if (fd == job->stream && job->phase >= RUNNING) {
        // Nothing comes from pi-spawn but its end.
        char discard[64];
        ssize_t got;
        while ((got = recv(fd, discard, sizeof(discard), MSG_DONTWAIT)) > 0 || (got < 0 && errno == EINTR)) { }
        if (got == 0 || (got < 0 && errno != EAGAIN) || ended) {
            job->standInGone = 1;
            watch(job->stream, EVFILT_READ, EV_DELETE, job);
            if (job->phase == EXITED) {
                while (waitpid(job->pid, NULL, 0) < 0 && errno == EINTR) { }
                return freeJob(job);
            }
            kill(job->pid, SIGKILL); // (pi-spawn was killed with SIGKILL: so is the program.)
        }
        return;
    }
    if (fd == job->control && job->phase >= RUNNING) {
        // pi-bin has nothing more to say; once it is gone, what the program used goes nowhere.
        char discard[64];
        ssize_t got;
        while ((got = recv(fd, discard, sizeof(discard), MSG_DONTWAIT)) > 0 || (got < 0 && errno == EINTR)) { }
        if (got == 0 || (got < 0 && errno != EAGAIN))
            watch(job->control, EVFILT_READ, EV_DELETE, job);
        return;
    }
    if (fd == job->stream && job->version == PIBOLT_SPAWN_VERSION_READY) {
        // A pi-spawn --ready that is gone before its request: nothing to do for it.
        char discard[64];
        ssize_t got;
        while ((got = recv(fd, discard, sizeof(discard), MSG_DONTWAIT)) > 0 || (got < 0 && errno == EINTR)) { }
        if (got == 0 || (got < 0 && errno != EAGAIN))
            freeJob(job);
        return;
    }

    // The request, as it comes: from pi-spawn (version 1) or pi-bin (version 2).
    for (;;) {
        int got;
        switch (job->phase) {
        case HEADER:
            got = receiveHeader(job);
            if (got > 0)
                nextPart(job, TARGETS, (size_t)job->request.nfds * sizeof(int32_t));
            break;
        case TARGETS:
            got = receive(fd, job->request.targets, job);
            if (got > 0) {
                for (int i = 0; i < job->count; i++) {
                    if (job->request.targets[i] < 0 || job->request.targets[i] >= 4096)
                        return refuse(job, PIBOLT_SPAWN_UNAVAILABLE, 0);
                }
                nextPart(job, PARAMS, sizeof(job->params));
            }
            break;
        case PARAMS:
            got = receive(fd, &job->params, job);
            if (got > 0) {
                struct pibolt_spawn_params* params = &job->params;
                uint64_t size = (uint64_t)params->path_len + params->argv_len + params->envp_len;
                if (size > (64u << 20) || params->path_len > (1u << 20))
                    return refuse(job, PIBOLT_SPAWN_UNAVAILABLE, 0);
                job->strings = malloc(size ? size : 1);
                if (!job->strings)
                    return refuse(job, PIBOLT_SPAWN_UNAVAILABLE, 0);
                nextPart(job, STRINGS, size);
            }
            break;
        case STRINGS:
            got = receive(fd, job->strings, job);
            if (got > 0)
                return start(job);
            break;
        default:
            return;
        }
        if (got < 0) {
            // pi-bin let a pi-spawn --ready go without a request; or pi-spawn (or pi-bin) is gone, or the request is not
            // valid: pi-spawn starts the program itself (version 1), pi-bin another way (version 2).
            if (job->phase == HEADER && job->have == 0 && ended)
                return freeJob(job);
            return refuse(job, PIBOLT_SPAWN_UNAVAILABLE, 0);
        }
        if (got == 0)
            return;
    }
}

// One datagram from a pi-spawn; -1 when there is none.
static int serve(int socket_)
{
    struct pibolt_spawn_request request;
    // Room for more descriptors than a message can carry (about 254 on macOS): a control message cut short would still leave
    // the ones that did not fit open here, unseen.
    union {
        struct cmsghdr header;
        char space[CMSG_SPACE(1024 * sizeof(int))];
    } control;
    struct iovec vector = { &request, sizeof(request) };
    struct msghdr message = { .msg_iov = &vector, .msg_iovlen = 1, .msg_control = &control, .msg_controllen = sizeof(control) };
    ssize_t size = recvmsg(socket_, &message, MSG_DONTWAIT);
    if (size < 0)
        return errno == EINTR ? 0 : -1;

    int fds[PIBOLT_SPAWN_MAX_FDS + 2];
    int count = 0;
    int excess = 0;
    for (struct cmsghdr* header = CMSG_FIRSTHDR(&message); header; header = CMSG_NXTHDR(&message, header)) {
        if (header->cmsg_level != SOL_SOCKET || header->cmsg_type != SCM_RIGHTS)
            continue;
        int n = (int)((header->cmsg_len - CMSG_LEN(0)) / sizeof(int));
        for (int i = 0; i < n; i++) {
            int fd;
            memcpy(&fd, CMSG_DATA(header) + i * sizeof(int), sizeof(int));
            // More than a request can carry: not kept for the helper's lifetime, and the request is not valid.
            if (count < PIBOLT_SPAWN_MAX_FDS + 2)
                fds[count++] = fd;
            else {
                close(fd);
                excess = 1;
            }
        }
    }
    size_t header = offsetof(struct pibolt_spawn_request, targets);
    int valid = !excess && !(message.msg_flags & (MSG_CTRUNC | MSG_TRUNC)) && (size_t)size >= header && request.magic == PIBOLT_SPAWN_MAGIC
        && request.nfds >= 0 && request.nfds <= PIBOLT_SPAWN_MAX_FDS && count == request.nfds + 2
        && ((request.version == PIBOLT_SPAWN_VERSION && (size_t)size == header + (size_t)request.nfds * sizeof(int32_t))
            || (request.version == PIBOLT_SPAWN_VERSION_READY && request.nfds == 0 && (size_t)size == sizeof(struct pibolt_spawn_ready)));
    for (int i = 0; valid && i < request.nfds; i++)
        valid = request.targets[i] >= 0 && request.targets[i] < 4096;
    struct job* job = valid ? newJob(request.version, fds[0], request.version == PIBOLT_SPAWN_VERSION_READY ? fds[1] : -1) : NULL;
    if (!job) {
        // pi-spawn waits for an answer on the stream, the first descriptor (it keeps its own copy of it until then), and
        // then starts the program itself (version 1), or exits (version 2).
        if (count > 0)
            reply(fds[0], PIBOLT_SPAWN_UNAVAILABLE, 0);
        closeDescriptors(fds, count);
        return 0;
    }
    if (request.version == PIBOLT_SPAWN_VERSION) {
        job->directory = fds[1];
        job->count = request.nfds;
        memcpy(job->fds, fds + 2, sizeof(int) * (size_t)request.nfds);
        memcpy(&job->request, &request, (size_t)size);
        nextPart(job, PARAMS, sizeof(job->params));
        watch(job->stream, EVFILT_READ, EV_ADD, job);
        readable(job, job->stream, 0);
    } else {
        job->umask = ((struct pibolt_spawn_ready*)&request)->umask;
        nextPart(job, HEADER, offsetof(struct pibolt_spawn_request, targets));
        reply(job->stream, PIBOLT_SPAWN_REGISTERED, 0);
        reply(job->control, PIBOLT_SPAWN_READY, 0);
        watch(job->stream, EVFILT_READ, EV_ADD, job);
        watch(job->control, EVFILT_READ, EV_ADD, job);
    }
    return 0;
}

static void serveUntilParentExits(int socket_, pid_t parent)
{
    // Out of pi-bin's process group (the terminal's signals are not for the helper), but in its session: a program can only
    // join pi-bin's group from there.
    setpgid(0, 0);
    struct sigaction ignore = { .sa_handler = SIG_IGN };
    const int ignored[] = { SIGHUP, SIGINT, SIGQUIT, SIGPIPE, SIGTSTP, SIGTTIN, SIGTTOU };
    for (size_t i = 0; i < sizeof(ignored) / sizeof(ignored[0]); i++)
        sigaction(ignored[i], &ignore, NULL);
    // The programs are its children, waited for as each exits (kqueue): their zombies are kept until then.
    struct sigaction byDefault = { .sa_handler = SIG_DFL };
    sigaction(SIGCHLD, &byDefault, NULL);
    // A descriptor or two for every program running at once.
    struct rlimit files;
    if (!getrlimit(RLIMIT_NOFILE, &files) && files.rlim_cur < OPEN_MAX) {
        files.rlim_cur = files.rlim_max < OPEN_MAX ? files.rlim_max : OPEN_MAX;
        setrlimit(RLIMIT_NOFILE, &files);
    }

    // Nothing of pi-bin's: a pipe that pi-bin writes to must close when pi-bin and its programs are done with it.
    int null = open("/dev/null", O_RDWR);
    if (null >= 0) {
        dup2(null, 0);
        dup2(null, 1);
        dup2(null, 2);
    }
    struct proc_fdinfo open_[512];
    int listed = proc_pidinfo(getpid(), PROC_PIDLISTFDS, 0, open_, sizeof(open_));
    if (listed <= 0 || listed >= (int)sizeof(open_)) {
        int top = getdtablesize();
        for (int fd = 3; fd < top; fd++) {
            if (fd != socket_)
                close(fd);
        }
    } else {
        for (int i = 0; i < listed / (int)sizeof(open_[0]); i++) {
            if (open_[i].proc_fd > 2 && open_[i].proc_fd != socket_)
                close(open_[i].proc_fd);
        }
    }

    // Take the socket over: until the helper first receives on it, its peer's LOCAL_PEERPID is the launcher's (pi-bin's),
    // and pi-spawn watches the helper by that pid.
    char none;
    recv(socket_, &none, 0, MSG_DONTWAIT | MSG_PEEK);
    queue = kqueue();
    if (queue < 0)
        _exit(0);
    fcntl(queue, F_SETFD, FD_CLOEXEC);
    struct kevent changes[2];
    // NOTE_EXEC: pi-bin replaced by another program in the same process (`--herdr-pi` starts the launcher again, which forks a
    // helper of its own) closes pi-bin's end of the socket, which pi-bin keeps close-on-exec. The launcher's own start of
    // pi-bin keeps it open.
    EV_SET(&changes[0], parent, EVFILT_PROC, EV_ADD, NOTE_EXIT | NOTE_EXEC, 0, NULL);
    EV_SET(&changes[1], socket_, EVFILT_READ, EV_ADD, 0, 0, NULL);
    if (kevent(queue, changes, 2, NULL, 0, NULL) < 0 || getppid() != parent)
        _exit(0);
    int serving = 1;
    for (;;) {
        // Once pi-bin is gone, until the last of its programs has exited.
        if (!serving && !live)
            _exit(0);
        struct kevent events[64];
        int got = kevent(queue, NULL, 0, events, 64, NULL);
        if (got < 0 && errno == EINTR)
            continue;
        if (got <= 0)
            _exit(0);
        for (int i = 0; i < got; i++) {
            struct kevent* event = &events[i];
            struct job* job = event->udata;
            if (job && job->dead)
                continue;
            if (event->filter == EVFILT_PROC && job) {
                exitedJob(job);
                continue;
            }
            if (event->filter == EVFILT_PROC) {
                int stop = !!(event->fflags & NOTE_EXIT);
                // (A datagram socket whose peer has closed is no longer connected.)
                struct sockaddr_storage peer;
                socklen_t length = sizeof(peer);
                if (!stop && getpeername(socket_, (struct sockaddr*)&peer, &length) && errno == ENOTCONN)
                    stop = 1;
                if (stop && serving) {
                    serving = 0;
                    close(socket_); // (Its filters go with it.)
                }
                continue;
            }
            if (event->filter == EVFILT_READ && job) {
                readable(job, (int)event->ident, !!(event->flags & EV_EOF) && event->data == 0);
                continue;
            }
            if (event->filter == EVFILT_READ && serving)
                while (!serve(socket_)) { }
        }
        while (deadJobs) {
            struct job* dead = deadJobs;
            deadJobs = dead->nextDead;
            free(dead);
        }
    }
}

int pibolt_spawn_helper_start(void)
{
    int pair[2];
    if (socketpair(AF_UNIX, SOCK_DGRAM, 0, pair))
        return -1;
    int kept = fcntl(pair[0], F_DUPFD, PIBOLT_SPAWN_HELPER_MIN_FD);
    close(pair[0]);
    // The helper's end above 2 as well: the helper puts /dev/null on 0 to 2 (pi may be started with them closed).
    int served = fcntl(pair[1], F_DUPFD, 3);
    close(pair[1]);
    pair[1] = served;
    if (kept < 0 || served < 0) {
        if (kept >= 0)
            close(kept);
        if (served >= 0)
            close(served);
        return -1;
    }
    // Room for the requests of many programs started at once (macOS's default is about 4 KB).
    int room = 256 * 1024;
    setsockopt(pair[1], SOL_SOCKET, SO_RCVBUF, &room, sizeof(room));
    pid_t parent = getpid();
    pid_t helper = fork();
    if (helper == 0) {
        close(kept);
        serveUntilParentExits(pair[1], parent);
        _exit(0);
    }
    close(pair[1]);
    if (helper < 0) {
        close(kept);
        return -1;
    }
    return kept;
}
