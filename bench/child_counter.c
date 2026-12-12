// Stands in for a program (ripgrep, fd) that Pi starts, to count what it costs: runs $COUNTED_<name> (name: this file's
// own name, e.g. rg) with the same arguments, and once it exits appends "name pid cpu_us instructions" to $COUNTED_LOG (on
// Linux instructions are 0: no counters there). Signals Pi sends it (it stops ripgrep at the result limit) go on to the
// program. Built by search_bench.py: cc -O2 -o rg child_counter.c
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>
#ifdef __APPLE__
#include <libproc.h>
#include <mach/mach_time.h>
#endif

static pid_t child;

static void forward(int sig) {
	if (child > 0) kill(child, sig);
}

int main(int argc, char **argv) {
	(void)argc;
	const char *name = strrchr(argv[0], '/') ? strrchr(argv[0], '/') + 1 : argv[0];
	char key[256];
	snprintf(key, sizeof key, "COUNTED_%s", name);
	const char *real = getenv(key);
	if (!real) {
		fprintf(stderr, "child_counter: %s is not set\n", key);
		return 127;
	}
	child = fork();
	if (child == 0) {
		argv[0] = (char *)real;
		execv(real, argv);
		_exit(127);
	}
	signal(SIGTERM, forward);
	signal(SIGINT, forward);
	signal(SIGHUP, forward);
	signal(SIGPIPE, forward);
	unsigned long long instructions = 0;
#ifdef __APPLE__
	siginfo_t info;
	while (waitid(P_PID, child, &info, WEXITED | WNOWAIT) != 0 && errno == EINTR) {
	}
	struct rusage_info_v4 ri;
	if (proc_pid_rusage(child, RUSAGE_INFO_V4, (rusage_info_t *)&ri) == 0) instructions = ri.ri_instructions;
#endif
	int status = 0;
	struct rusage ru;
	while (wait4(child, &status, 0, &ru) < 0 && errno == EINTR) {
	}
	long long cpu_us = (long long)ru.ru_utime.tv_sec * 1000000 + ru.ru_utime.tv_usec + (long long)ru.ru_stime.tv_sec * 1000000 +
					   ru.ru_stime.tv_usec;
	const char *log = getenv("COUNTED_LOG");
	if (log) {
		FILE *f = fopen(log, "a");
		if (f) {
			fprintf(f, "%s %d %lld %llu\n", name, (int)child, cpu_us, instructions);
			fclose(f);
		}
	}
	if (WIFSIGNALED(status)) {
		signal(WTERMSIG(status), SIG_DFL);
		raise(WTERMSIG(status));
	}
	return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}
