// How the programs Pi starts on macOS get the system's own process setup (docs/ARCHITECTURE.md, "The macOS ARM64 port"). pi-bin
// runs at its linked address,
// and macOS passes that on to every process it starts, and to theirs. So the launcher (darwin-launcher.c) forks a helper
// before it starts pi-bin (darwin-spawn-helper.c): a process started the usual way, which is not pi-bin's descendant. The helper
// starts the programs; pi-spawn (darwin-spawn-proxy.c), pi-bin's child, stands in for each until it exits, so that pi-bin waits
// for pi-spawn as it would for the program.
//
// pi-spawn is started in one of two ways (Bun's posix_spawn.rs):
//
// - For one program, in its place (version 1). pi-spawn -> helper, a datagram on the helper's socket, with SCM_RIGHTS: a
//   stream socket, which the rest goes over; the directory to start the program in; then the files the program gets
//   (`targets`: as which descriptor each). pi-spawn -> helper, on the stream: struct pibolt_spawn_params, then the path, the
//   arguments and the environment. helper -> pi-spawn, on the stream: struct pibolt_spawn_reply, `started` (or `failed`,
//   `unavailable`), then `exited`, then `usage` followed by struct pibolt_spawn_usage. pi-spawn -> pi-bin, on the status pipe:
//   the reply `started` or `failed`; nothing if pi-spawn started the program itself. After `started`, before pi-spawn exits:
//   `usage` and what the program used (pi-bin's wait for pi-spawn sees only pi-spawn's own).
//
// - Ahead of the program, ready for the next one (version 2: `pi-spawn --ready <helper's socket> <control socket>`). pi-spawn
//   -> helper, struct pibolt_spawn_ready with two sockets: its own stream, and the control socket, a stream to pi-bin.
//   helper -> pi-spawn: `registered`; helper -> pi-bin: `ready`. Then pi-bin -> helper, on the control socket, a request
//   that does not go through pi-spawn: struct pibolt_spawn_request (with SCM_RIGHTS: the directory, then the files), then
//   the params, path, arguments and environment as above. The program gets the umask that pi-spawn was started with, not
//   the params' (pi-bin cannot read its own without changing it for a moment, for all of its threads). helper -> pi-bin: `started` (or `failed`, `unavailable`), and
//   after the program has exited `usage`; helper -> pi-spawn: `started`, then `exited`. pi-bin waits for pi-spawn, which
//   exits as the program did. So the start of pi-spawn itself is not part of the time pi-bin waits to start a program.
#pragma once
#include <stdint.h>

#define PIBOLT_SPAWN_MAGIC 0x50425350u // "PBSP"
#define PIBOLT_SPAWN_VERSION 1u
#define PIBOLT_SPAWN_VERSION_READY 2u
#define PIBOLT_SPAWN_MAX_FDS 126
#define PIBOLT_SPAWN_RLIMITS 9 // RLIM_NLIMITS

// Where the program goes, as the process group and session pi-spawn was started in say.
enum pibolt_spawn_mode {
    PIBOLT_SPAWN_SHARE_GROUP = 0, // pi-spawn is in pi-bin's group: the program joins it, as it would have
    PIBOLT_SPAWN_NEW_GROUP = 1, // pi-spawn leads a group of its own: the program leads one
    PIBOLT_SPAWN_NEW_SESSION = 2, // pi-spawn leads a session (detached): the program leads one
};

struct pibolt_spawn_request {
    uint32_t magic;
    uint32_t version;
    int32_t nfds;
    int32_t targets[PIBOLT_SPAWN_MAX_FDS];
};

// A pi-spawn --ready to the helper. (The start of struct pibolt_spawn_request, with no targets.)
struct pibolt_spawn_ready {
    uint32_t magic;
    uint32_t version; // PIBOLT_SPAWN_VERSION_READY
    int32_t nfds; // 0
    uint32_t umask;
};

struct pibolt_spawn_params {
    uint32_t mode;
    int32_t pgid;
    uint32_t ignored_signals; // bit n: signal n is ignored
    uint32_t blocked_signals; // bit n: signal n is blocked
    uint32_t umask;
    uint32_t path_len; // with the NUL
    uint32_t argc;
    uint32_t argv_len; // the arguments, each with its NUL
    uint32_t envc;
    uint32_t envp_len;
    uint64_t rlimits[PIBOLT_SPAWN_RLIMITS][2]; // soft, hard
};

enum pibolt_spawn_reply_kind {
    PIBOLT_SPAWN_STARTED = 1, // value: the program's pid
    PIBOLT_SPAWN_FAILED = 2, // value: errno, from posix_spawn
    PIBOLT_SPAWN_UNAVAILABLE = 3, // the helper cannot do it: pi-spawn starts the program itself
    PIBOLT_SPAWN_EXITED = 4, // value: the wait status
    PIBOLT_SPAWN_USAGE = 5, // value: 0; struct pibolt_spawn_usage follows
    PIBOLT_SPAWN_REGISTERED = 6, // to a pi-spawn --ready: the helper has its sockets
    PIBOLT_SPAWN_READY = 7, // to pi-bin, on the control socket of a pi-spawn --ready: requests can come
};

// What the program used, as struct rusage has it (the rest of struct rusage: zero).
struct pibolt_spawn_usage {
    int64_t user_microseconds;
    int64_t system_microseconds;
    int64_t max_resident_bytes;
    int64_t page_ins; // ru_majflt
};

struct pibolt_spawn_reply {
    int32_t kind;
    int32_t value;
};

// For pi-bin, from the launcher: BUN_INTERNAL_SPAWN_HELPER=<pid of pi-bin>:<descriptor of the helper's socket>:<path of pi-spawn>.
#define PIBOLT_SPAWN_HELPER_ENV "BUN_INTERNAL_SPAWN_HELPER"
// The lowest descriptor the launcher gives the socket in pi-bin, out of the way of the descriptors programs are given.
#define PIBOLT_SPAWN_HELPER_MIN_FD 64

// darwin-spawn-helper.c: forks the helper; returns the descriptor of the socket pi-bin keeps, or -1.
int pibolt_spawn_helper_start(void);
