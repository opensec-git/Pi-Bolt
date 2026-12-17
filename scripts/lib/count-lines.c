// Optional Node-API byte scans for tool output, saved subagent previews, and parallel literal file prefiltering.
#include <node_api.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#ifndef _WIN32
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <sys/stat.h>
#include <unistd.h>
#if defined(__ARM_NEON) || defined(__aarch64__)
#include <arm_neon.h>
#endif
#endif

static bool input_bytes(napi_env env, napi_callback_info info, const uint8_t **bytes, size_t *length) {
    napi_value input;
    size_t argc = 1;
    napi_typedarray_type type;
    void *data;
    if (napi_get_cb_info(env, info, &argc, &input, NULL, NULL) != napi_ok ||
        argc != 1 || napi_get_typedarray_info(env, input, &type, length, &data, NULL, NULL) != napi_ok ||
        type != napi_uint8_array) {
        napi_throw_type_error(env, NULL, "Expected a Uint8Array");
        return false;
    }
    *bytes = data;
    return true;
}

static napi_value count_line_feeds(napi_env env, napi_callback_info info) {
    const uint8_t *bytes;
    size_t length;
    napi_value result;
    if (!input_bytes(env, info, &bytes, &length)) return NULL;
    size_t lines = 0;
    while (length) {
        // A 16-bit sum gives the compiler narrower SIMD lanes. Each block fits
        // even when every byte is a newline.
        size_t block = length > UINT16_MAX ? UINT16_MAX : length;
        uint16_t subtotal = 0;
        for (size_t i = 0; i < block; i++) subtotal += bytes[i] == '\n';
        lines += subtotal;
        bytes += block;
        length -= block;
    }
    if (napi_create_double(env, (double)lines, &result) != napi_ok) return NULL;
    return result;
}

static bool is_hex_digit(uint8_t c) {
    return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}

// Start inside a JSON string, immediately after a complete unit. Non-ASCII bytes,
// including malformed UTF-8, decode to non-structural characters or U+FFFD.
static size_t string_body_end(const uint8_t *bytes, size_t length) {
    size_t i = 0;
    while (i < length) {
        // The reduction vectorizes on arm64 and x86 without unaligned or out-of-range loads.
        if (length - i >= 64) {
            uint8_t special = 0;
            for (size_t j = 0; j < 64; j++) {
                uint8_t c = bytes[i + j];
                special |= (c < 0x20) | (c == '"') | (c == '\\');
            }
            if (!special) {
                i += 64;
                continue;
            }
        }
        // Process the rest of this group, including whole escapes crossing the group boundary.
        size_t stop = i + (length - i < 64 ? length - i : 64);
        while (i < stop) {
            uint8_t c = bytes[i];
            if (c < 0x20 || c == '"') return i;
            if (c != '\\') {
                i++;
                continue;
            }
            if (length - i < 2) return i;
            switch (bytes[i + 1]) {
                case '"': case '\\': case '/': case 'b': case 'f': case 'n': case 'r': case 't':
                    i += 2;
                    break;
                case 'u':
                    if (length - i < 6) return i;
                    for (size_t j = 2; j < 6; j++) if (!is_hex_digit(bytes[i + j])) return i;
                    i += 6;
                    break;
                default:
                    return i;
            }
        }
    }
    return i;
}

static napi_value json_string_body_end(napi_env env, napi_callback_info info) {
    const uint8_t *bytes;
    size_t length;
    napi_value result;
    if (!input_bytes(env, info, &bytes, &length)) return NULL;
    if (napi_create_double(env, (double)string_body_end(bytes, length), &result) != napi_ok) return NULL;
    return result;
}

#ifndef _WIN32

#define MAX_FILTER_NEEDLES 64
#define FILTER_BATCH_FILES 16
#define FILTER_MAX_THREADS 6

typedef struct {
    uint8_t *bytes;
    size_t len;
    int32_t pivot; // First non-ASCII-letter byte for ignoreCase, or -1 if all ASCII letters.
} FilterNeedle;

typedef struct {
    const char *path_arena;
    const size_t *path_offsets;
    size_t num_files;
    const FilterNeedle *needles;
    size_t num_needles;
    bool ignore_case;
    size_t whole_file_bytes;
    uint8_t *flags;
    size_t next_idx;
} FilterContext;

static inline bool ascii_ieq(const uint8_t *p, const uint8_t *needle_lower, size_t nlen) {
    for (size_t k = 0; k < nlen; k++) {
        uint8_t c = p[k];
        if (c >= 'A' && c <= 'Z') c += 32;
        if (c != needle_lower[k]) return false;
    }
    return true;
}

static bool contains_exact(const uint8_t *data, size_t len, const uint8_t *needle, size_t nlen) {
    if (nlen == 0) return true;
    if (nlen > len) return false;
    if (nlen == 1) return memchr(data, needle[0], len) != NULL;
    uint8_t first = needle[0];
    uint8_t last = needle[nlen - 1];
    size_t max_start = len - nlen;
    const uint8_t *p = data;
    const uint8_t *end = data + max_start + 1;
    while (p < end) {
        const uint8_t *hit = (const uint8_t *)memchr(p, first, (size_t)(end - p));
        if (!hit) return false;
        if (hit[nlen - 1] == last && (nlen == 2 || memcmp(hit + 1, needle + 1, nlen - 2) == 0)) {
            return true;
        }
        p = hit + 1;
    }
    return false;
}

static bool contains_icase(const uint8_t *data, size_t len, const FilterNeedle *n) {
    size_t nlen = n->len;
    if (nlen == 0) return true;
    if (nlen > len) return false;
    const uint8_t *needle = n->bytes;
    if (n->pivot >= 0) {
        size_t piv = (size_t)n->pivot;
        uint8_t pb = needle[piv];
        const uint8_t *p = data + piv;
        const uint8_t *end = data + (len - nlen) + piv + 1;
        while (p < end) {
            const uint8_t *hit = (const uint8_t *)memchr(p, pb, (size_t)(end - p));
            if (!hit) return false;
            const uint8_t *cand = hit - piv;
            if (ascii_ieq(cand, needle, nlen)) return true;
            p = hit + 1;
        }
        return false;
    }
    // All bytes in `needle` are lowercase ASCII letters 'a'..'z', so `(c | 0x20) == first` is exact.
    uint8_t first = needle[0];
    size_t limit = len - nlen + 1;
    size_t i = 0;
#if defined(__ARM_NEON) || defined(__aarch64__)
    uint8x16_t v_mask = vdupq_n_u8(0x20);
    uint8x16_t v_first = vdupq_n_u8(first);
    while (i + 16 <= limit) {
        uint8x16_t chunk = vld1q_u8(data + i);
        uint8x16_t eq = vceqq_u8(vorrq_u8(chunk, v_mask), v_first);
        if (vmaxvq_u8(eq) != 0) {
            for (size_t j = 0; j < 16; j++) {
                if ((data[i + j] | 0x20) == first && (nlen == 1 || ascii_ieq(data + i + j, needle, nlen))) {
                    return true;
                }
            }
        }
        i += 16;
    }
#endif
    for (; i < limit; i++) {
        if ((data[i] | 0x20) == first && (nlen == 1 || ascii_ieq(data + i, needle, nlen))) {
            return true;
        }
    }
    return false;
}

static uint8_t check_one_file(const FilterContext *ctx, const char *path, uint8_t **buf_ptr, size_t *cap_ptr) {
    int fd = open(path, O_RDONLY | O_NONBLOCK);
    if (fd < 0) return 0;
    struct stat st;
    if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)) {
        close(fd);
        return 0;
    }
    if (st.st_size <= 0) {
        close(fd);
        return 0;
    }
    size_t size = (size_t)st.st_size;
    if (size > ctx->whole_file_bytes) {
        close(fd);
        return 1; // Let JS searchInPieces handle large files identically.
    }
    if (*cap_ptr < size) {
        size_t next_cap = *cap_ptr ? *cap_ptr : 65536;
        while (next_cap < size) next_cap *= 2;
        if (next_cap > ctx->whole_file_bytes) next_cap = ctx->whole_file_bytes;
        uint8_t *grown = (uint8_t *)realloc(*buf_ptr, next_cap);
        if (!grown) {
            close(fd);
            return 1; // Out of memory fallback to JS.
        }
        *buf_ptr = grown;
        *cap_ptr = next_cap;
    }
    uint8_t *buf = *buf_ptr;
    size_t total = 0;
    while (total < size) {
        ssize_t n = read(fd, buf + total, size - total);
        if (n < 0) {
            if (errno == EINTR) continue;
            close(fd);
            return 0;
        }
        if (n == 0) break;
        total += (size_t)n;
    }
    close(fd);
    if (total == 0) return 0;

    const uint8_t *data = buf;
    size_t len = total;
    if (len >= 3 && buf[0] == 0xEF && buf[1] == 0xBB && buf[2] == 0xBF) {
        data = buf + 3;
        len = total - 3;
    } else if (len >= 2 && ((buf[0] == 0xFF && buf[1] == 0xFE) || (buf[0] == 0xFE && buf[1] == 0xFF))) {
        return 1; // Let JS withoutByteOrderMark decode UTF-16 files identically.
    }
    if (len == 0) return 0;

    bool found = false;
    if (ctx->ignore_case) {
        for (size_t k = 0; k < ctx->num_needles; k++) {
            if (contains_icase(data, len, &ctx->needles[k])) {
                found = true;
                break;
            }
        }
    } else {
        for (size_t k = 0; k < ctx->num_needles; k++) {
            if (contains_exact(data, len, ctx->needles[k].bytes, ctx->needles[k].len)) {
                found = true;
                break;
            }
        }
    }
    if (!found) return 0;
    // Skip binary files (NUL byte anywhere in decoded UTF-8 content), matching native-search.ts binary === "skip".
    if (memchr(data, 0, len) != NULL) return 0;
    return 1;
}

static void *filter_worker(void *arg) {
    FilterContext *ctx = (FilterContext *)arg;
    size_t cap = 65536;
    uint8_t *buf = (uint8_t *)malloc(cap);
    if (!buf) cap = 0;
    for (;;) {
        size_t start = __atomic_fetch_add(&ctx->next_idx, FILTER_BATCH_FILES, __ATOMIC_RELAXED);
        if (start >= ctx->num_files) break;
        size_t end = start + FILTER_BATCH_FILES;
        if (end > ctx->num_files) end = ctx->num_files;
        for (size_t i = start; i < end; i++) {
            const char *path = ctx->path_arena + ctx->path_offsets[i];
            ctx->flags[i] = check_one_file(ctx, path, &buf, &cap);
        }
    }
    free(buf);
    return NULL;
}

static napi_value filter_files(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4];
    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 4) {
        napi_throw_type_error(env, NULL, "filterFiles expects (paths, needles, ignoreCase, wholeFileBytes)");
        return NULL;
    }
    bool is_paths_arr = false, is_needles_arr = false;
    if (napi_is_array(env, argv[0], &is_paths_arr) != napi_ok || !is_paths_arr ||
        napi_is_array(env, argv[1], &is_needles_arr) != napi_ok || !is_needles_arr) {
        napi_throw_type_error(env, NULL, "paths and needles must be arrays");
        return NULL;
    }
    bool ignore_case = false;
    double whole_file_d = 0;
    if (napi_get_value_bool(env, argv[2], &ignore_case) != napi_ok ||
        napi_get_value_double(env, argv[3], &whole_file_d) != napi_ok) {
        napi_throw_type_error(env, NULL, "invalid ignoreCase or wholeFileBytes");
        return NULL;
    }
    size_t whole_file_bytes = whole_file_d > 0 ? (size_t)whole_file_d : (2 * 1024 * 1024);

    uint32_t num_files = 0, num_needles = 0;
    if (napi_get_array_length(env, argv[0], &num_files) != napi_ok ||
        napi_get_array_length(env, argv[1], &num_needles) != napi_ok) {
        return NULL;
    }
    if (num_needles == 0 || num_needles > MAX_FILTER_NEEDLES) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        return null_val;
    }

    napi_value ab = NULL, result = NULL;
    void *flags_data = NULL;
    if (napi_create_arraybuffer(env, num_files, &flags_data, &ab) != napi_ok ||
        napi_create_typedarray(env, napi_uint8_array, num_files, ab, 0, &result) != napi_ok) {
        return NULL;
    }
    if (num_files == 0) return result;
    memset(flags_data, 0, num_files);

    FilterNeedle needles[MAX_FILTER_NEEDLES];
    memset(needles, 0, sizeof(needles));
    bool ok = true;
    for (uint32_t k = 0; k < num_needles; k++) {
        napi_value item;
        napi_typedarray_type type;
        size_t nlen = 0;
        void *ndata = NULL;
        if (napi_get_element(env, argv[1], k, &item) != napi_ok ||
            napi_get_typedarray_info(env, item, &type, &nlen, &ndata, NULL, NULL) != napi_ok ||
            type != napi_uint8_array || nlen == 0) {
            ok = false;
            break;
        }
        uint8_t *copy = (uint8_t *)malloc(nlen);
        if (!copy) {
            ok = false;
            break;
        }
        memcpy(copy, ndata, nlen);
        int32_t pivot = -1;
        if (ignore_case) {
            for (size_t j = 0; j < nlen; j++) {
                uint8_t c = copy[j];
                if (c >= 0x80) {
                    // Non-ASCII ignoreCase is left to JS.
                    free(copy);
                    ok = false;
                    break;
                }
                if (c >= 'A' && c <= 'Z') {
                    c += 32;
                    copy[j] = c;
                }
                if (pivot < 0 && !(c >= 'a' && c <= 'z')) {
                    pivot = (int32_t)j;
                }
            }
            if (!ok) break;
        }
        needles[k].bytes = copy;
        needles[k].len = nlen;
        needles[k].pivot = pivot;
    }

    size_t *path_offsets = NULL;
    char *path_arena = NULL;
    if (ok) {
        path_offsets = (size_t *)malloc(num_files * sizeof(size_t));
        size_t arena_cap = (size_t)num_files * 96 + 256;
        size_t arena_len = 0;
        path_arena = (char *)malloc(arena_cap);
        if (!path_offsets || !path_arena) ok = false;
        for (uint32_t i = 0; ok && i < num_files; i++) {
            napi_value elem;
            size_t str_len = 0;
            if (napi_get_element(env, argv[0], i, &elem) != napi_ok ||
                napi_get_value_string_utf8(env, elem, NULL, 0, &str_len) != napi_ok) {
                ok = false;
                break;
            }
            if (arena_len + str_len + 1 > arena_cap) {
                while (arena_len + str_len + 1 > arena_cap) arena_cap *= 2;
                char *grown = (char *)realloc(path_arena, arena_cap);
                if (!grown) {
                    ok = false;
                    break;
                }
                path_arena = grown;
            }
            path_offsets[i] = arena_len;
            size_t copied = 0;
            if (napi_get_value_string_utf8(env, elem, path_arena + arena_len, str_len + 1, &copied) != napi_ok) {
                ok = false;
                break;
            }
            arena_len += copied + 1;
        }
    }

    if (ok) {
        FilterContext ctx = {
            .path_arena = path_arena,
            .path_offsets = path_offsets,
            .num_files = num_files,
            .needles = needles,
            .num_needles = num_needles,
            .ignore_case = ignore_case,
            .whole_file_bytes = whole_file_bytes,
            .flags = (uint8_t *)flags_data,
            .next_idx = 0,
        };
        long cpus = sysconf(_SC_NPROCESSORS_ONLN);
        size_t max_t = cpus > 1 ? (size_t)cpus : 1;
        if (max_t > FILTER_MAX_THREADS) max_t = FILTER_MAX_THREADS;
        size_t nthreads = num_files < 64 ? 1 : (num_files / 32);
        if (nthreads < 1) nthreads = 1;
        if (nthreads > max_t) nthreads = max_t;

        pthread_t threads[FILTER_MAX_THREADS];
        size_t spawned = 0;
        for (size_t t = 1; t < nthreads; t++) {
            if (pthread_create(&threads[spawned], NULL, filter_worker, &ctx) == 0) {
                spawned++;
            }
        }
        filter_worker(&ctx);
        for (size_t t = 0; t < spawned; t++) {
            pthread_join(threads[t], NULL);
        }
    }

    free(path_arena);
    free(path_offsets);
    for (uint32_t k = 0; k < num_needles; k++) free(needles[k].bytes);

    if (!ok) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        return null_val;
    }
    return result;
}

typedef struct {
    const char *path_arena;
    const size_t *path_offsets;
    size_t num_folders;
    double *stamps;
    bool first;
    double changed_before;
    size_t next_idx;
    int failed;
} StampContext;

static inline double timespec_to_ms(time_t sec, long nsec) {
    return (double)sec * 1000.0 + (double)nsec / 1e6;
}

static void *stamp_worker(void *arg) {
    StampContext *ctx = (StampContext *)arg;
    for (;;) {
        if (__atomic_load_n(&ctx->failed, __ATOMIC_RELAXED)) break;
        size_t start = __atomic_fetch_add(&ctx->next_idx, 16, __ATOMIC_RELAXED);
        if (start >= ctx->num_folders) break;
        size_t end = start + 16;
        if (end > ctx->num_folders) end = ctx->num_folders;
        for (size_t k = start; k < end; k++) {
            if (__atomic_load_n(&ctx->failed, __ATOMIC_RELAXED)) return NULL;
            const char *path = ctx->path_arena + ctx->path_offsets[k];
            struct stat st;
            if (stat(path, &st) != 0 || !S_ISDIR(st.st_mode)) {
                __atomic_store_n(&ctx->failed, 1, __ATOMIC_RELAXED);
                return NULL;
            }
#ifdef __APPLE__
            double mtime_ms = timespec_to_ms(st.st_mtimespec.tv_sec, st.st_mtimespec.tv_nsec);
            double ctime_ms = timespec_to_ms(st.st_ctimespec.tv_sec, st.st_ctimespec.tv_nsec);
#else
            double mtime_ms = timespec_to_ms(st.st_mtim.tv_sec, st.st_mtim.tv_nsec);
            double ctime_ms = timespec_to_ms(st.st_ctim.tv_sec, st.st_ctim.tv_nsec);
#endif
            double size = (double)st.st_size;
            double ino = (double)st.st_ino;
            size_t at = 4 * k;
            if (ctx->first) {
                if (!(mtime_ms < ctx->changed_before && ctime_ms < ctx->changed_before)) {
                    __atomic_store_n(&ctx->failed, 1, __ATOMIC_RELAXED);
                    return NULL;
                }
                ctx->stamps[at] = mtime_ms;
                ctx->stamps[at + 1] = ctime_ms;
                ctx->stamps[at + 2] = size;
                ctx->stamps[at + 3] = ino;
            } else if (
                ctx->stamps[at] != mtime_ms ||
                ctx->stamps[at + 1] != ctime_ms ||
                ctx->stamps[at + 2] != size ||
                ctx->stamps[at + 3] != ino
            ) {
                __atomic_store_n(&ctx->failed, 1, __ATOMIC_RELAXED);
                return NULL;
            }
        }
    }
    return NULL;
}

static napi_value check_folder_stamps(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4];
    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 4) {
        napi_throw_type_error(env, NULL, "checkFolderStamps expects (folders, stamps, first, changedBefore)");
        return NULL;
    }
    bool is_arr = false;
    uint32_t num_folders = 0;
    if (napi_is_array(env, argv[0], &is_arr) != napi_ok || !is_arr ||
        napi_get_array_length(env, argv[0], &num_folders) != napi_ok) {
        return NULL;
    }
    napi_typedarray_type ta_type;
    size_t ta_len = 0;
    void *ta_data = NULL;
    if (napi_get_typedarray_info(env, argv[1], &ta_type, &ta_len, &ta_data, NULL, NULL) != napi_ok ||
        ta_type != napi_float64_array || ta_len < (size_t)num_folders * 4) {
        napi_throw_type_error(env, NULL, "stamps must be a Float64Array of length >= 4 * folders.length");
        return NULL;
    }
    bool first = false;
    double changed_before = 0;
    if (napi_get_value_bool(env, argv[2], &first) != napi_ok ||
        napi_get_value_double(env, argv[3], &changed_before) != napi_ok) {
        return NULL;
    }
    if (num_folders == 0) {
        napi_value res;
        napi_get_boolean(env, true, &res);
        return res;
    }

    size_t *path_offsets = (size_t *)malloc(num_folders * sizeof(size_t));
    size_t arena_cap = (size_t)num_folders * 96 + 256;
    size_t arena_len = 0;
    char *path_arena = (char *)malloc(arena_cap);
    bool ok = path_offsets != NULL && path_arena != NULL;
    for (uint32_t i = 0; ok && i < num_folders; i++) {
        napi_value elem;
        size_t str_len = 0;
        if (napi_get_element(env, argv[0], i, &elem) != napi_ok ||
            napi_get_value_string_utf8(env, elem, NULL, 0, &str_len) != napi_ok) {
            ok = false;
            break;
        }
        if (arena_len + str_len + 1 > arena_cap) {
            while (arena_len + str_len + 1 > arena_cap) arena_cap *= 2;
            char *grown = (char *)realloc(path_arena, arena_cap);
            if (!grown) { ok = false; break; }
            path_arena = grown;
        }
        path_offsets[i] = arena_len;
        size_t copied = 0;
        if (napi_get_value_string_utf8(env, elem, path_arena + arena_len, str_len + 1, &copied) != napi_ok) {
            ok = false;
            break;
        }
        arena_len += copied + 1;
    }

    bool unchanged = false;
    if (ok) {
        StampContext ctx = {
            .path_arena = path_arena,
            .path_offsets = path_offsets,
            .num_folders = num_folders,
            .stamps = (double *)ta_data,
            .first = first,
            .changed_before = changed_before,
            .next_idx = 0,
            .failed = 0,
        };
        long cpus = sysconf(_SC_NPROCESSORS_ONLN);
        size_t max_t = cpus > 1 ? (size_t)cpus : 1;
        if (max_t > FILTER_MAX_THREADS) max_t = FILTER_MAX_THREADS;
        size_t nthreads = num_folders < 64 ? 1 : (num_folders / 32);
        if (nthreads < 1) nthreads = 1;
        if (nthreads > max_t) nthreads = max_t;
        pthread_t threads[FILTER_MAX_THREADS];
        size_t spawned = 0;
        for (size_t t = 1; t < nthreads; t++) {
            if (pthread_create(&threads[spawned], NULL, stamp_worker, &ctx) == 0) spawned++;
        }
        stamp_worker(&ctx);
        for (size_t t = 0; t < spawned; t++) pthread_join(threads[t], NULL);
        unchanged = ctx.failed == 0;
    }

    free(path_arena);
    free(path_offsets);
    napi_value res;
    napi_get_boolean(env, unchanged, &res);
    return res;
}

typedef struct {
    char *names_buf;
    size_t names_len;
    size_t names_cap;
    size_t *name_offsets;
    uint32_t *name_lens;
    uint8_t *kinds;
    size_t count;
    size_t cap;
} DirList;

typedef struct {
    const char *path_arena;
    const size_t *path_offsets;
    const size_t *path_lens;
    size_t num_dirs;
    DirList *lists;
    size_t next_idx;
} ReadDirsContext;

static void dir_list_free(DirList *list) {
    free(list->names_buf);
    free(list->name_offsets);
    free(list->name_lens);
    free(list->kinds);
}

static void read_one_dir(const char *dir_path, size_t dir_len, DirList *out) {
    DIR *dp = opendir(dir_path);
    if (!dp) return;
    char *full_path = NULL;
    size_t full_cap = 0;
    struct dirent *de;
    while ((de = readdir(dp)) != NULL) {
        const char *name = de->d_name;
        if (name[0] == '.' && (name[1] == '\0' || (name[1] == '.' && name[2] == '\0'))) continue;
        uint8_t kind = 3;
        switch (de->d_type) {
            case DT_REG: kind = 0; break;
            case DT_DIR: kind = 1; break;
            case DT_LNK: kind = 2; break;
            case DT_UNKNOWN: {
                size_t nlen = strlen(name);
                size_t need = dir_len + 1 + nlen + 1;
                if (need > full_cap) {
                    size_t next_cap = full_cap ? full_cap * 2 : 512;
                    while (next_cap < need) next_cap *= 2;
                    char *grown = (char *)realloc(full_path, next_cap);
                    if (!grown) break;
                    full_path = grown;
                    full_cap = next_cap;
                }
                memcpy(full_path, dir_path, dir_len);
                size_t pos = dir_len;
                if (pos > 0 && full_path[pos - 1] != '/') full_path[pos++] = '/';
                memcpy(full_path + pos, name, nlen + 1);
                struct stat st;
                if (lstat(full_path, &st) == 0) {
                    if (S_ISREG(st.st_mode)) kind = 0;
                    else if (S_ISDIR(st.st_mode)) kind = 1;
                    else if (S_ISLNK(st.st_mode)) kind = 2;
                }
                break;
            }
            default:
                break;
        }
        if (kind == 3) continue;
        size_t nlen = strlen(name);
        if (out->count == out->cap) {
            size_t next_cap = out->cap ? out->cap * 2 : 32;
            size_t *no = (size_t *)realloc(out->name_offsets, next_cap * sizeof(size_t));
            uint32_t *nl = (uint32_t *)realloc(out->name_lens, next_cap * sizeof(uint32_t));
            uint8_t *nk = (uint8_t *)realloc(out->kinds, next_cap * sizeof(uint8_t));
            if (!no || !nl || !nk) {
                if (no) out->name_offsets = no;
                if (nl) out->name_lens = nl;
                if (nk) out->kinds = nk;
                break;
            }
            out->name_offsets = no;
            out->name_lens = nl;
            out->kinds = nk;
            out->cap = next_cap;
        }
        if (out->names_len + nlen > out->names_cap) {
            size_t next_cap = out->names_cap ? out->names_cap * 2 : 1024;
            while (next_cap < out->names_len + nlen) next_cap *= 2;
            char *nb = (char *)realloc(out->names_buf, next_cap);
            if (!nb) break;
            out->names_buf = nb;
            out->names_cap = next_cap;
        }
        out->name_offsets[out->count] = out->names_len;
        out->name_lens[out->count] = (uint32_t)nlen;
        out->kinds[out->count] = kind;
        memcpy(out->names_buf + out->names_len, name, nlen);
        out->names_len += nlen;
        out->count++;
    }
    free(full_path);
    closedir(dp);
}

static void *read_dirs_worker(void *arg) {
    ReadDirsContext *ctx = (ReadDirsContext *)arg;
    for (;;) {
        size_t idx = __atomic_fetch_add(&ctx->next_idx, 1, __ATOMIC_RELAXED);
        if (idx >= ctx->num_dirs) break;
        read_one_dir(ctx->path_arena + ctx->path_offsets[idx], ctx->path_lens[idx], &ctx->lists[idx]);
    }
    return NULL;
}

static napi_value read_dirs_batch(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value arg;
    if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) != napi_ok || argc < 1) {
        napi_throw_type_error(env, NULL, "readDirsBatch expects (dirs)");
        return NULL;
    }
    bool is_arr = false;
    uint32_t num_dirs = 0;
    if (napi_is_array(env, arg, &is_arr) != napi_ok || !is_arr ||
        napi_get_array_length(env, arg, &num_dirs) != napi_ok) {
        return NULL;
    }

    size_t *path_offsets = num_dirs ? (size_t *)malloc(num_dirs * sizeof(size_t)) : NULL;
    size_t *path_lens = num_dirs ? (size_t *)malloc(num_dirs * sizeof(size_t)) : NULL;
    size_t arena_cap = (size_t)num_dirs * 96 + 256;
    size_t arena_len = 0;
    char *path_arena = (char *)malloc(arena_cap);
    DirList *lists = num_dirs ? (DirList *)calloc(num_dirs, sizeof(DirList)) : NULL;
    bool ok = path_arena != NULL && (num_dirs == 0 || (path_offsets != NULL && path_lens != NULL && lists != NULL));

    for (uint32_t i = 0; ok && i < num_dirs; i++) {
        napi_value elem;
        size_t str_len = 0;
        if (napi_get_element(env, arg, i, &elem) != napi_ok ||
            napi_get_value_string_utf8(env, elem, NULL, 0, &str_len) != napi_ok) {
            ok = false;
            break;
        }
        if (arena_len + str_len + 1 > arena_cap) {
            while (arena_len + str_len + 1 > arena_cap) arena_cap *= 2;
            char *grown = (char *)realloc(path_arena, arena_cap);
            if (!grown) { ok = false; break; }
            path_arena = grown;
        }
        path_offsets[i] = arena_len;
        size_t copied = 0;
        if (napi_get_value_string_utf8(env, elem, path_arena + arena_len, str_len + 1, &copied) != napi_ok) {
            ok = false;
            break;
        }
        path_lens[i] = copied;
        arena_len += copied + 1;
    }

    napi_value result = NULL;
    if (ok) {
        ReadDirsContext ctx = {
            .path_arena = path_arena,
            .path_offsets = path_offsets,
            .path_lens = path_lens,
            .num_dirs = num_dirs,
            .lists = lists,
            .next_idx = 0,
        };
        long cpus = sysconf(_SC_NPROCESSORS_ONLN);
        size_t max_t = cpus > 1 ? (size_t)cpus : 1;
        if (max_t > FILTER_MAX_THREADS) max_t = FILTER_MAX_THREADS;
        size_t nthreads = num_dirs < 8 ? 1 : (num_dirs / 4);
        if (nthreads < 1) nthreads = 1;
        if (nthreads > max_t) nthreads = max_t;
        pthread_t threads[FILTER_MAX_THREADS];
        size_t spawned = 0;
        for (size_t t = 1; t < nthreads; t++) {
            if (pthread_create(&threads[spawned], NULL, read_dirs_worker, &ctx) == 0) spawned++;
        }
        read_dirs_worker(&ctx);
        for (size_t t = 0; t < spawned; t++) pthread_join(threads[t], NULL);

        size_t total_entries = 0;
        for (uint32_t d = 0; d < num_dirs; d++) total_entries += lists[d].count;

        napi_value names_arr = NULL, kinds_ab = NULL, kinds_ta = NULL, offsets_ab = NULL, offsets_ta = NULL;
        void *kinds_data = NULL, *offsets_data = NULL;
        if (napi_create_object(env, &result) == napi_ok &&
            napi_create_array_with_length(env, total_entries, &names_arr) == napi_ok &&
            napi_create_arraybuffer(env, total_entries, &kinds_data, &kinds_ab) == napi_ok &&
            napi_create_typedarray(env, napi_uint8_array, total_entries, kinds_ab, 0, &kinds_ta) == napi_ok &&
            napi_create_arraybuffer(env, ((size_t)num_dirs + 1) * sizeof(uint32_t), &offsets_data, &offsets_ab) == napi_ok &&
            napi_create_typedarray(env, napi_uint32_array, (size_t)num_dirs + 1, offsets_ab, 0, &offsets_ta) == napi_ok) {
            uint8_t *kinds_out = (uint8_t *)kinds_data;
            uint32_t *offsets_out = (uint32_t *)offsets_data;
            uint32_t cursor = 0;
            for (uint32_t d = 0; d < num_dirs; d++) {
                offsets_out[d] = cursor;
                DirList *list = &lists[d];
                for (size_t j = 0; j < list->count; j++) {
                    napi_value s;
                    if (napi_create_string_utf8(env, list->names_buf + list->name_offsets[j], list->name_lens[j], &s) != napi_ok ||
                        napi_set_element(env, names_arr, cursor, s) != napi_ok) {
                        ok = false;
                        break;
                    }
                    kinds_out[cursor] = list->kinds[j];
                    cursor++;
                }
                if (!ok) break;
            }
            offsets_out[num_dirs] = cursor;
            if (ok) {
                napi_set_named_property(env, result, "names", names_arr);
                napi_set_named_property(env, result, "kinds", kinds_ta);
                napi_set_named_property(env, result, "offsets", offsets_ta);
            }
        } else {
            ok = false;
        }
    }

    if (lists) {
        for (uint32_t d = 0; d < num_dirs; d++) dir_list_free(&lists[d]);
        free(lists);
    }
    free(path_arena);
    free(path_offsets);
    free(path_lens);

    if (!ok) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        return null_val;
    }
    return result;
}

#endif

NAPI_MODULE_INIT() {
    napi_value fn, scan;
    if (napi_create_function(env, "countLineFeeds", NAPI_AUTO_LENGTH, count_line_feeds, NULL, &fn) != napi_ok)
        return NULL;
    if (napi_create_function(env, "jsonStringBodyEnd", NAPI_AUTO_LENGTH, json_string_body_end, NULL, &scan) != napi_ok ||
        napi_set_named_property(env, fn, "jsonStringBodyEnd", scan) != napi_ok) return NULL;
#ifndef _WIN32
    napi_value filter, stamps, readdirs;
    if (napi_create_function(env, "filterFiles", NAPI_AUTO_LENGTH, filter_files, NULL, &filter) != napi_ok ||
        napi_set_named_property(env, fn, "filterFiles", filter) != napi_ok) return NULL;
    if (napi_create_function(env, "checkFolderStamps", NAPI_AUTO_LENGTH, check_folder_stamps, NULL, &stamps) != napi_ok ||
        napi_set_named_property(env, fn, "checkFolderStamps", stamps) != napi_ok) return NULL;
    if (napi_create_function(env, "readDirsBatch", NAPI_AUTO_LENGTH, read_dirs_batch, NULL, &readdirs) != napi_ok ||
        napi_set_named_property(env, fn, "readDirsBatch", readdirs) != napi_ok) return NULL;
#endif
    return fn;
}
