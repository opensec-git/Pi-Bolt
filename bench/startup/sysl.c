// Interposer: logs file-system and memory calls with the thread's instruction count, to $SYSL_OUT at exit.
#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdarg.h>
#include <fcntl.h>
#include <unistd.h>
#include <dirent.h>
#include <pthread.h>
#include <sys/stat.h>
#include <sys/mman.h>
#include <mach/mach_time.h>
#include <dlfcn.h>
#include <mach-o/dyld.h>
extern int thread_selfcounts(int type, void *buf, size_t nbytes);
#define DYLD_INTERPOSE(_r, _o) __attribute__((used)) static struct { const void *r; const void *o; } _interpose_##_o __attribute__((section("__DATA,__interpose"))) = {(const void *)(unsigned long)&_r, (const void *)(unsigned long)&_o};
typedef struct { uint64_t instr; int main; char s[200]; } ent;
static ent *E; static size_t N, CAP = 60000; static pthread_t mainth; static long exit_at = -1;
static uint64_t ic(void) { uint64_t b[2] = {0, 0}; thread_selfcounts(1, b, sizeof b); return b[0]; }
static void logf_(const char *fmt, ...) {
  if (!E || N >= CAP) return;
  ent *e = &E[__atomic_fetch_add(&N, 1, __ATOMIC_RELAXED)];
  e->instr = ic(); e->main = pthread_equal(pthread_self(), mainth);
  va_list ap; va_start(ap, fmt); vsnprintf(e->s, sizeof e->s, fmt, ap); va_end(ap);
  if ((long)N == exit_at) _exit(0);
}
static void dump(void) {
  const char *p = getenv("SYSL_OUT"); if (!p) return;
  FILE *f = fopen(p, "a"); if (!f) return;
  fprintf(f, "# pid %d %s\n", getpid(), getprogname());
  size_t n = N < CAP ? N : CAP;
  for (size_t i = 0; i < n; i++) fprintf(f, "%llu\t%d\t%s\n", (unsigned long long)E[i].instr, E[i].main, E[i].s);
  fclose(f);
}
__attribute__((constructor)) static void init(void) {
  mainth = pthread_self(); E = malloc(CAP * sizeof *E); { const char *x = getenv("SYSL_EXIT_AT"); if (x) exit_at = atol(x); } logf_("ctor %s slide=%lx", getprogname(), (long)_dyld_get_image_vmaddr_slide(0)); atexit(dump);
}
static int my_open(const char *path, int flags, ...) { va_list ap; va_start(ap, flags); int mode = va_arg(ap, int); va_end(ap);
  int r = open(path, flags, mode); logf_("open %s = %d", path, r); return r; }
DYLD_INTERPOSE(my_open, open)
static int my_openat(int fd, const char *path, int flags, ...) { va_list ap; va_start(ap, flags); int mode = va_arg(ap, int); va_end(ap);
  int r = openat(fd, path, flags, mode); logf_("openat %s = %d", path, r); return r; }
DYLD_INTERPOSE(my_openat, openat)
static int my_stat(const char *p, struct stat *s) { int r = stat(p, s); logf_("stat %s = %d", p, r); return r; }
DYLD_INTERPOSE(my_stat, stat)
static int my_lstat(const char *p, struct stat *s) { int r = lstat(p, s); logf_("lstat %s = %d", p, r); return r; }
DYLD_INTERPOSE(my_lstat, lstat)
static int my_fstatat(int fd, const char *p, struct stat *s, int fl) { int r = fstatat(fd, p, s, fl); logf_("fstatat %s = %d", p, r); return r; }
DYLD_INTERPOSE(my_fstatat, fstatat)
static int my_fstat(int fd, struct stat *s) { int r = fstat(fd, s); logf_("fstat %d = %d", fd, r); return r; }
DYLD_INTERPOSE(my_fstat, fstat)
static int my_access(const char *p, int m) { int r = access(p, m); logf_("access %s = %d", p, r); return r; }
DYLD_INTERPOSE(my_access, access)
static ssize_t my_read(int fd, void *b, size_t n) { ssize_t r = read(fd, b, n); logf_("read %d %zu = %zd", fd, n, r); return r; }
DYLD_INTERPOSE(my_read, read)
static ssize_t my_pread(int fd, void *b, size_t n, off_t o) { ssize_t r = pread(fd, b, n, o); logf_("pread %d %zu @%lld = %zd", fd, n, (long long)o, r); return r; }
DYLD_INTERPOSE(my_pread, pread)
static ssize_t my_write(int fd, const void *b, size_t n) { ssize_t r = write(fd, b, n); logf_("write %d %zu", fd, n); return r; }
DYLD_INTERPOSE(my_write, write)
static void *my_mmap(void *a, size_t l, int p, int f, int fd, off_t o) { void *r = mmap(a, l, p, f, fd, o); logf_("mmap %p %zu prot=%d flags=%x fd=%d @%lld", r, l, p, f, fd, (long long)o); return r; }
DYLD_INTERPOSE(my_mmap, mmap)
static int my_mkdir(const char *p, mode_t m) { int r = mkdir(p, m); logf_("mkdir %s = %d", p, r); return r; }
DYLD_INTERPOSE(my_mkdir, mkdir)
static int my_rmdir(const char *p) { int r = rmdir(p); logf_("rmdir %s = %d", p, r); return r; }
DYLD_INTERPOSE(my_rmdir, rmdir)
static int my_getdirentries(int fd, char *b, int n, long *base) { int r = getdirentries(fd, b, n, base); logf_("getdirentries %d = %d", fd, r); return r; }
static char *my_realpath(const char *p, char *o) { char *r = realpath(p, o); logf_("realpath %s", p); return r; }
DYLD_INTERPOSE(my_realpath, realpath)
static ssize_t my_readlink(const char *p, char *b, size_t n) { ssize_t r = readlink(p, b, n); logf_("readlink %s = %zd", p, r); return r; }
DYLD_INTERPOSE(my_readlink, readlink)
static int my_close(int fd) { int r = close(fd); logf_("close %d", fd); return r; }
DYLD_INTERPOSE(my_close, close)
static int my_pthread_create(pthread_t *t, const pthread_attr_t *a, void *(*f)(void *), void *arg) { int r = pthread_create(t, a, f, arg); logf_("pthread_create"); return r; }
DYLD_INTERPOSE(my_pthread_create, pthread_create)
static char *my_getenv(const char *n) { char *r = getenv(n); logf_("getenv %s%s", n, r ? "=set" : ""); return r; }
DYLD_INTERPOSE(my_getenv, getenv)
static void *my_dlopen(const char *p, int m) { logf_("dlopen> %s", p ? p : "null"); void *r = dlopen(p, m); logf_("dlopen< %s", p ? p : "null"); return r; }
#include <dlfcn.h>
#include <mach-o/dyld.h>
DYLD_INTERPOSE(my_dlopen, dlopen)
extern int openat_nc(int, const char *, int, ...) __asm("_openat$NOCANCEL");
static int my_openat_nc(int fd, const char *path, int flags, ...) { va_list ap; va_start(ap, flags); int mode = va_arg(ap, int); va_end(ap);
  int r = openat_nc(fd, path, flags, mode); logf_("openat %s = %d", path, r); return r; }
DYLD_INTERPOSE(my_openat_nc, openat_nc)
extern ssize_t read_nc(int, void *, size_t) __asm("_read$NOCANCEL");
static ssize_t my_read_nc(int fd, void *b, size_t n) { ssize_t r = read_nc(fd, b, n); logf_("read %d %zu = %zd", fd, n, r); return r; }
DYLD_INTERPOSE(my_read_nc, read_nc)
extern ssize_t pread_nc(int, void *, size_t, off_t) __asm("_pread$NOCANCEL");
static ssize_t my_pread_nc(int fd, void *b, size_t n, off_t o) { ssize_t r = pread_nc(fd, b, n, o); logf_("pread %d %zu @%lld = %zd", fd, n, (long long)o, r); return r; }
DYLD_INTERPOSE(my_pread_nc, pread_nc)
extern char *realpath_x(const char *, char *) __asm("_realpath$DARWIN_EXTSN");
static char *my_realpath_x(const char *p, char *o) { char *r = realpath_x(p, o); logf_("realpath %s", p); return r; }
DYLD_INTERPOSE(my_realpath_x, realpath_x)
extern int getdirentries64_(int, char *, size_t, off_t *) __asm("___getdirentries64");
static int my_gde(int fd, char *b, size_t n, off_t *base) { int r = getdirentries64_(fd, b, n, base); logf_("getdirentries %d = %d", fd, r); return r; }
DYLD_INTERPOSE(my_gde, getdirentries64_)
static int my_mkdirat(int fd, const char *p, mode_t m) { int r = mkdirat(fd, p, m); logf_("mkdirat %s = %d", p, r); return r; }
DYLD_INTERPOSE(my_mkdirat, mkdirat)
static int my_unlinkat(int fd, const char *p, int f) { int r = unlinkat(fd, p, f); logf_("unlinkat %s = %d", p, r); return r; }
DYLD_INTERPOSE(my_unlinkat, unlinkat)
static int my_faccessat(int fd, const char *p, int m, int f) { int r = faccessat(fd, p, m, f); logf_("faccessat %s = %d", p, r); return r; }
DYLD_INTERPOSE(my_faccessat, faccessat)
static int my_utimensat(int fd, const char *p, const struct timespec t[2], int f) { int r = utimensat(fd, p, t, f); logf_("utimensat %s = %d", p, r); return r; }
DYLD_INTERPOSE(my_utimensat, utimensat)
static int my_readlinkat(int fd, const char *p, char *b, size_t n) { int r = (int)readlinkat(fd, p, b, n); logf_("readlinkat %s = %d", p, r); return r; }
DYLD_INTERPOSE(my_readlinkat, readlinkat)
extern int close_nc(int) __asm("_close$NOCANCEL");
static int my_close_nc(int fd) { int r = close_nc(fd); logf_("close %d", fd); return r; }
DYLD_INTERPOSE(my_close_nc, close_nc)
