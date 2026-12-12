// Probe: records (kind, id, thread instructions, mach time) at each mark; writes them at exit to $PM_OUT.
#include <node_api.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <mach/mach_time.h>
#include <libproc.h>
extern int thread_selfcounts(int type, void *buf, size_t nbytes);
typedef struct { int kind; uint64_t instr, t; char id[120]; } rec_t;
static rec_t *recs; static size_t n, cap; static int registered;
static uint64_t instr_now(void) { uint64_t b[2] = {0, 0}; thread_selfcounts(1, b, sizeof b); return b[0]; }
static void add(int kind, const char *id) {
  if (n == cap) { cap = cap ? cap * 2 : 8192; recs = realloc(recs, cap * sizeof *recs); }
  rec_t *r = &recs[n++]; r->kind = kind; r->instr = instr_now(); r->t = mach_absolute_time();
  strncpy(r->id, id, sizeof r->id - 1); r->id[sizeof r->id - 1] = 0;
}
static void dump(void) {
  const char *p = getenv("PM_OUT"); if (!p) return;
  add(9, "atexit");
  struct rusage_info_v4 ri; uint64_t total = 0;
  if (proc_pid_rusage(getpid(), RUSAGE_INFO_V4, (rusage_info_t *)&ri) == 0) total = ri.ri_instructions;
  mach_timebase_info_data_t tb; mach_timebase_info(&tb);
  FILE *f = fopen(p, "a"); if (!f) return;
  fprintf(f, "# pid %d process_instructions %llu\n", getpid(), (unsigned long long)total);
  for (size_t i = 0; i < n; i++)
    fprintf(f, "%d\t%llu\t%.3f\t%s\n", recs[i].kind, (unsigned long long)recs[i].instr,
            (double)recs[i].t * tb.numer / tb.denom / 1e6, recs[i].id);
  fclose(f);
}
static napi_value Mark(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2]; napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  int32_t kind = 0; char id[120] = ""; size_t len;
  if (argc > 0) napi_get_value_int32(env, argv[0], &kind);
  if (argc > 1) napi_get_value_string_utf8(env, argv[1], id, sizeof id, &len);
  add(kind, id); return NULL;
}
NAPI_MODULE_INIT() {
  if (!registered) { registered = 1; add(0, "addon.loaded"); atexit(dump); }
  napi_value fn; napi_create_function(env, "mark", NAPI_AUTO_LENGTH, Mark, NULL, &fn);
  napi_set_named_property(env, exports, "mark", fn); return exports;
}
