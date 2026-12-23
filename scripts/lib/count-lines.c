// Optional Node-API byte scans for tool output, saved subagent previews, and parallel literal file prefiltering.
#if !defined(_WIN32) && !defined(_GNU_SOURCE)
#define _GNU_SOURCE
#endif
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

// Zero-CRT Node-API bindings resolved dynamically from the host executable (Bun or Node),
// avoiding node_api.h and node.lib build-time dependencies on Windows.
#define NAPI_AUTO_LENGTH ((size_t)-1)
typedef void *napi_env;
typedef void *napi_value;
typedef void *napi_callback_info;
typedef int napi_status;
#define napi_ok 0
typedef enum {
    napi_int8_array,
    napi_uint8_array,
    napi_uint8_clamped_array,
    napi_int16_array,
    napi_uint16_array,
    napi_int32_array,
    napi_uint32_array,
    napi_float32_array,
    napi_float64_array,
    napi_bigint64_array,
    napi_biguint64_array,
} napi_typedarray_type;
typedef napi_value (__cdecl *napi_callback)(napi_env, napi_callback_info);
typedef napi_status (__cdecl *fn_napi_get_cb_info)(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
typedef napi_status (__cdecl *fn_napi_get_typedarray_info)(napi_env, napi_value, napi_typedarray_type *, size_t *, void **, napi_value *, size_t *);
typedef napi_status (__cdecl *fn_napi_throw_type_error)(napi_env, const char *, const char *);
typedef napi_status (__cdecl *fn_napi_create_double)(napi_env, double, napi_value *);
typedef napi_status (__cdecl *fn_napi_create_function)(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
typedef napi_status (__cdecl *fn_napi_set_named_property)(napi_env, napi_value, const char *, napi_value);
typedef napi_status (__cdecl *fn_napi_create_string_utf8)(napi_env, const char *, size_t, napi_value *);
typedef napi_status (__cdecl *fn_napi_get_boolean)(napi_env, bool, napi_value *);

static fn_napi_get_cb_info p_napi_get_cb_info;
static fn_napi_get_typedarray_info p_napi_get_typedarray_info;
static fn_napi_throw_type_error p_napi_throw_type_error;
static fn_napi_create_double p_napi_create_double;
static fn_napi_create_function p_napi_create_function;
static fn_napi_set_named_property p_napi_set_named_property;
static fn_napi_create_string_utf8 p_napi_create_string_utf8;
static fn_napi_get_boolean p_napi_get_boolean;

#define napi_get_cb_info p_napi_get_cb_info
#define napi_get_typedarray_info p_napi_get_typedarray_info
#define napi_throw_type_error p_napi_throw_type_error
#define napi_create_double p_napi_create_double
#define napi_create_function p_napi_create_function
#define napi_set_named_property p_napi_set_named_property
#define napi_create_string_utf8 p_napi_create_string_utf8
#define napi_get_boolean p_napi_get_boolean

// Satisfy the x64 MSVC/clang-cl floating-point marker when linking with /NODEFAULTLIB.
int _fltused = 0;

static void *win_node_symbol(const char *name) {
    HMODULE mod = GetModuleHandleA(NULL);
    void *proc = mod ? (void *)GetProcAddress(mod, name) : NULL;
    if (proc) return proc;
    mod = GetModuleHandleA("node.dll");
    return mod ? (void *)GetProcAddress(mod, name) : NULL;
}

static bool init_win_napi(void) {
    p_napi_get_cb_info = (fn_napi_get_cb_info)win_node_symbol("napi_get_cb_info");
    p_napi_get_typedarray_info = (fn_napi_get_typedarray_info)win_node_symbol("napi_get_typedarray_info");
    p_napi_throw_type_error = (fn_napi_throw_type_error)win_node_symbol("napi_throw_type_error");
    p_napi_create_double = (fn_napi_create_double)win_node_symbol("napi_create_double");
    p_napi_create_function = (fn_napi_create_function)win_node_symbol("napi_create_function");
    p_napi_set_named_property = (fn_napi_set_named_property)win_node_symbol("napi_set_named_property");
    p_napi_create_string_utf8 = (fn_napi_create_string_utf8)win_node_symbol("napi_create_string_utf8");
    p_napi_get_boolean = (fn_napi_get_boolean)win_node_symbol("napi_get_boolean");
    return p_napi_get_cb_info && p_napi_get_typedarray_info && p_napi_throw_type_error &&
           p_napi_create_double && p_napi_create_function && p_napi_set_named_property &&
           p_napi_create_string_utf8 && p_napi_get_boolean;
}
#else
#include <math.h>
#include <node_api.h>
#include <stdlib.h>
#include <string.h>
#endif

#ifndef _WIN32
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#if defined(__linux__)
#include <linux/futex.h>
#include <sys/syscall.h>
#if defined(__GLIBC__)
#include <malloc.h>
#endif
#elif defined(__APPLE__)
#include <malloc/malloc.h>
#endif
#endif

#if defined(__ARM_NEON) || defined(__aarch64__)
#include <arm_neon.h>
#elif (defined(__x86_64__) || defined(_M_X64)) && (defined(__GNUC__) || defined(__clang__))
#include <immintrin.h>
#ifdef _WIN32
#include <intrin.h>
#endif
#define PIBOLT_X86_DISPATCH 1
#if (defined(__GNUC__) && !defined(__clang__) && __GNUC__ >= 7) || (defined(__clang__) && __clang_major__ >= 7)
#define PIBOLT_HAVE_AVX512BW 1
#endif
#elif defined(__SSE2__) || defined(_M_X64)
#include <emmintrin.h>
#ifdef _WIN32
#include <intrin.h>
#endif
#endif

#ifdef PIBOLT_X86_DISPATCH
static size_t count_lf_scalar(const uint8_t *bytes, size_t length);
static size_t string_body_scan_scalar(const uint8_t *bytes, size_t length);
static size_t (*g_count_lf_fn)(const uint8_t *, size_t) = count_lf_scalar;
static size_t (*g_string_body_scan_fn)(const uint8_t *, size_t) = string_body_scan_scalar;
static const char *g_simd_level = "sse2";
static bool g_has_avx2 = false;
static bool g_has_avx512bw = false;
#elif defined(__ARM_NEON) || defined(__aarch64__)
static const char *g_simd_level = "neon";
#else
static const char *g_simd_level = "scalar";
#endif

#if !defined(__ARM_NEON) && !defined(__aarch64__)
static size_t count_lf_scalar(const uint8_t *bytes, size_t length) {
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
    return lines;
}
#endif

#if defined(__ARM_NEON) || defined(__aarch64__)
static size_t count_lf_neon(const uint8_t *bytes, size_t length) {
    size_t lines = 0;
    size_t i = 0;
    uint8x16_t v_nl = vdupq_n_u8('\n');
    while (i + 64 <= length) {
        size_t chunk_end = i + (252u * 64u);
        if (chunk_end > length) chunk_end = length - ((length - i) & 63u);
        uint8x16_t acc0 = vdupq_n_u8(0);
        uint8x16_t acc1 = vdupq_n_u8(0);
        uint8x16_t acc2 = vdupq_n_u8(0);
        uint8x16_t acc3 = vdupq_n_u8(0);
        while (i < chunk_end) {
            acc0 = vsubq_u8(acc0, vceqq_u8(vld1q_u8(bytes + i), v_nl));
            acc1 = vsubq_u8(acc1, vceqq_u8(vld1q_u8(bytes + i + 16), v_nl));
            acc2 = vsubq_u8(acc2, vceqq_u8(vld1q_u8(bytes + i + 32), v_nl));
            acc3 = vsubq_u8(acc3, vceqq_u8(vld1q_u8(bytes + i + 48), v_nl));
            i += 64;
        }
        uint16x8_t sum = vaddq_u16(vpaddlq_u8(acc0), vpaddlq_u8(acc1));
        sum = vaddq_u16(sum, vaddq_u16(vpaddlq_u8(acc2), vpaddlq_u8(acc3)));
        lines += (size_t)vaddvq_u16(sum);
    }
    while (i + 16 <= length) {
        uint8x16_t eq = vceqq_u8(vld1q_u8(bytes + i), v_nl);
        lines += (size_t)vaddvq_u8(vshrq_n_u8(eq, 7));
        i += 16;
    }
    for (; i < length; i++) lines += bytes[i] == '\n';
    return lines;
}
#endif

static inline size_t count_lf_fast(const uint8_t *bytes, size_t length) {
#ifdef PIBOLT_X86_DISPATCH
    return g_count_lf_fn(bytes, length);
#elif defined(__ARM_NEON) || defined(__aarch64__)
    return count_lf_neon(bytes, length);
#else
    return count_lf_scalar(bytes, length);
#endif
}

#ifdef PIBOLT_X86_DISPATCH
static __attribute__((noinline, target("sse2"))) size_t count_lf_sse2(const uint8_t *bytes, size_t length) {
    size_t lines = 0;
    size_t i = 0;
    __m128i v_nl = _mm_set1_epi8('\n');
    while (i + 16 <= length) {
        __m128i v = _mm_loadu_si128((const __m128i *)(bytes + i));
        uint32_t m = (uint32_t)_mm_movemask_epi8(_mm_cmpeq_epi8(v, v_nl));
        lines += (size_t)__builtin_popcount(m);
        i += 16;
    }
    for (; i < length; i++) lines += bytes[i] == '\n';
    return lines;
}

static __attribute__((noinline, target("avx2,bmi,bmi2,popcnt"))) size_t count_lf_avx2(const uint8_t *bytes, size_t length) {
    size_t lines = 0;
    size_t i = 0;
    __m256i v_nl = _mm256_set1_epi8('\n');
    __m256i v_zero = _mm256_setzero_si256();
    while (i + 64 <= length) {
        size_t chunk_end = i + (252u * 64u);
        if (chunk_end > length) chunk_end = length - ((length - i) & 63u);
        __m256i acc0 = _mm256_setzero_si256();
        __m256i acc1 = _mm256_setzero_si256();
        while (i < chunk_end) {
            __m256i v0 = _mm256_loadu_si256((const __m256i *)(bytes + i));
            __m256i v1 = _mm256_loadu_si256((const __m256i *)(bytes + i + 32));
            acc0 = _mm256_sub_epi8(acc0, _mm256_cmpeq_epi8(v0, v_nl));
            acc1 = _mm256_sub_epi8(acc1, _mm256_cmpeq_epi8(v1, v_nl));
            i += 64;
        }
        __m256i sad = _mm256_add_epi64(_mm256_sad_epu8(acc0, v_zero), _mm256_sad_epu8(acc1, v_zero));
        __m128i lo = _mm256_castsi256_si128(sad);
        __m128i hi = _mm256_extracti128_si256(sad, 1);
        __m128i sum = _mm_add_epi64(lo, hi);
        lines += (size_t)_mm_cvtsi128_si64(sum) + (size_t)_mm_cvtsi128_si64(_mm_srli_si128(sum, 8));
    }
    while (i + 32 <= length) {
        __m256i v = _mm256_loadu_si256((const __m256i *)(bytes + i));
        uint32_t m = (uint32_t)_mm256_movemask_epi8(_mm256_cmpeq_epi8(v, v_nl));
        lines += (size_t)__builtin_popcount(m);
        i += 32;
    }
    for (; i < length; i++) lines += bytes[i] == '\n';
    return lines;
}

#ifdef PIBOLT_HAVE_AVX512BW
static __attribute__((noinline, target("avx512f,avx512bw,bmi,bmi2,popcnt"))) size_t count_lf_avx512bw(const uint8_t *bytes, size_t length) {
    if (length < 256) return count_lf_avx2(bytes, length);
    size_t lines = 0;
    size_t i = 0;
    __m512i v_nl = _mm512_set1_epi8('\n');
    while (i + 128 <= length) {
        __m512i v0 = _mm512_loadu_si512((const void *)(bytes + i));
        __m512i v1 = _mm512_loadu_si512((const void *)(bytes + i + 64));
        __mmask64 m0 = _mm512_cmpeq_epi8_mask(v0, v_nl);
        __mmask64 m1 = _mm512_cmpeq_epi8_mask(v1, v_nl);
        lines += (size_t)__builtin_popcountll((unsigned long long)m0) +
                 (size_t)__builtin_popcountll((unsigned long long)m1);
        i += 128;
    }
    while (i + 64 <= length) {
        __m512i v = _mm512_loadu_si512((const void *)(bytes + i));
        __mmask64 m = _mm512_cmpeq_epi8_mask(v, v_nl);
        lines += (size_t)__builtin_popcountll((unsigned long long)m);
        i += 64;
    }
    if (i < length) lines += count_lf_avx2(bytes + i, length - i);
    return lines;
}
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
    size_t lines = count_lf_fast(bytes, length);
    if (napi_create_double(env, (double)lines, &result) != napi_ok) return NULL;
    return result;
}

static bool is_hex_digit(uint8_t c) {
    return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}

#if defined(__ARM_NEON) || defined(__aarch64__)
static inline uint64_t neon_movemask_nibble(uint8x16_t mask) {
    return vget_lane_u64(vreinterpret_u64_u8(vshrn_n_u16(vreinterpretq_u16_u8(mask), 4)), 0);
}

static size_t string_body_scan_neon(const uint8_t *bytes, size_t length) {
    size_t i = 0;
    uint8x16_t v_20 = vdupq_n_u8(0x20);
    uint8x16_t v_q = vdupq_n_u8('"');
    uint8x16_t v_b = vdupq_n_u8('\\');
    while (i + 16 <= length) {
        uint8x16_t v = vld1q_u8(bytes + i);
        uint8x16_t hit = vorrq_u8(vcltq_u8(v, v_20), vorrq_u8(vceqq_u8(v, v_q), vceqq_u8(v, v_b)));
        if (vmaxvq_u8(hit) != 0) {
            uint64_t m = neon_movemask_nibble(hit);
            return i + (size_t)(__builtin_ctzll(m) >> 2);
        }
        i += 16;
    }
    while (i < length) {
        uint8_t c = bytes[i];
        if (c < 0x20 || c == '"' || c == '\\') return i;
        i++;
    }
    return length;
}
#else
// Fast-forward to the first control byte (< 0x20), quote ('"'), or backslash ('\\').
static size_t string_body_scan_scalar(const uint8_t *bytes, size_t length) {
    size_t i = 0;
    while (i + 64 <= length) {
        uint8_t special = 0;
        for (size_t j = 0; j < 64; j++) {
            uint8_t c = bytes[i + j];
            special |= (c < 0x20) | (c == '"') | (c == '\\');
        }
        if (special) break;
        i += 64;
    }
    while (i < length) {
        uint8_t c = bytes[i];
        if (c < 0x20 || c == '"' || c == '\\') return i;
        i++;
    }
    return length;
}
#endif

#ifdef PIBOLT_X86_DISPATCH
static __attribute__((noinline, target("sse2"))) size_t string_body_scan_sse2(const uint8_t *bytes, size_t length) {
    size_t i = 0;
    __m128i v_1f = _mm_set1_epi8(0x1f);
    __m128i v_q = _mm_set1_epi8('"');
    __m128i v_b = _mm_set1_epi8('\\');
    while (i + 16 <= length) {
        __m128i v = _mm_loadu_si128((const __m128i *)(bytes + i));
        __m128i lt20 = _mm_cmpeq_epi8(_mm_max_epu8(v, v_1f), v_1f);
        __m128i eqq = _mm_cmpeq_epi8(v, v_q);
        __m128i eqb = _mm_cmpeq_epi8(v, v_b);
        uint32_t m = (uint32_t)_mm_movemask_epi8(_mm_or_si128(lt20, _mm_or_si128(eqq, eqb)));
        if (m) return i + (size_t)__builtin_ctz(m);
        i += 16;
    }
    while (i < length) {
        uint8_t c = bytes[i];
        if (c < 0x20 || c == '"' || c == '\\') return i;
        i++;
    }
    return length;
}

static __attribute__((noinline, target("avx2,bmi,bmi2,popcnt"))) size_t string_body_scan_avx2(const uint8_t *bytes, size_t length) {
    size_t i = 0;
    __m256i v_1f = _mm256_set1_epi8(0x1f);
    __m256i v_q = _mm256_set1_epi8('"');
    __m256i v_b = _mm256_set1_epi8('\\');
    while (i + 32 <= length) {
        __m256i v = _mm256_loadu_si256((const __m256i *)(bytes + i));
        __m256i lt20 = _mm256_cmpeq_epi8(_mm256_max_epu8(v, v_1f), v_1f);
        __m256i eqq = _mm256_cmpeq_epi8(v, v_q);
        __m256i eqb = _mm256_cmpeq_epi8(v, v_b);
        uint32_t m = (uint32_t)_mm256_movemask_epi8(_mm256_or_si256(lt20, _mm256_or_si256(eqq, eqb)));
        if (m) return i + (size_t)__builtin_ctz(m);
        i += 32;
    }
    while (i < length) {
        uint8_t c = bytes[i];
        if (c < 0x20 || c == '"' || c == '\\') return i;
        i++;
    }
    return length;
}

#ifdef PIBOLT_HAVE_AVX512BW
static __attribute__((noinline, target("avx512f,avx512bw,bmi,bmi2,popcnt"))) size_t string_body_scan_avx512bw(const uint8_t *bytes, size_t length) {
    if (length < 256) return string_body_scan_avx2(bytes, length);
    size_t i = 0;
    __m512i v_20 = _mm512_set1_epi8(0x20);
    __m512i v_q = _mm512_set1_epi8('"');
    __m512i v_b = _mm512_set1_epi8('\\');
    while (i + 64 <= length) {
        __m512i v = _mm512_loadu_si512((const void *)(bytes + i));
        __mmask64 m = _mm512_cmplt_epu8_mask(v, v_20) |
                      _mm512_cmpeq_epi8_mask(v, v_q) |
                      _mm512_cmpeq_epi8_mask(v, v_b);
        if (m) return i + (size_t)__builtin_ctzll((unsigned long long)m);
        i += 64;
    }
    return i + string_body_scan_avx2(bytes + i, length - i);
}
#endif
#endif

// Start inside a JSON string, immediately after a complete unit. Non-ASCII bytes,
// including malformed UTF-8, decode to non-structural characters or U+FFFD.
static size_t string_body_end(const uint8_t *bytes, size_t length) {
    size_t i = 0;
    while (i < length) {
#ifdef PIBOLT_X86_DISPATCH
        i += g_string_body_scan_fn(bytes + i, length - i);
#elif defined(__ARM_NEON) || defined(__aarch64__)
        i += string_body_scan_neon(bytes + i, length - i);
#else
        i += string_body_scan_scalar(bytes + i, length - i);
#endif
        if (i >= length) return length;
        uint8_t c = bytes[i];
        if (c < 0x20 || c == '"') return i;
        // c == '\\'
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
#define FILTER_BATCH_FILES 24
#ifdef __linux__
#define FILTER_MAX_THREADS 8
#elif defined(__APPLE__)
#define FILTER_MAX_THREADS 12
#else
#define FILTER_MAX_THREADS 8
#endif
#define FILTER_SCRATCH_MAX_KEEP (256 * 1024)
#define FILTER_INITIAL_READ 65536
#define WORKER_STACK_BYTES (512 * 1024)
#define DIR_GETDENTS_BUF_BYTES (32 * 1024)

typedef void (*PoolTaskFn)(void *ctx, size_t worker_id);

#ifdef __linux__
static inline void futex_wait(uint32_t *addr, uint32_t expected) {
    syscall(SYS_futex, addr, FUTEX_WAIT_PRIVATE, expected, NULL, NULL, 0);
}
static inline void futex_wake_one(uint32_t *addr) {
    syscall(SYS_futex, addr, FUTEX_WAKE_PRIVATE, 1, NULL, NULL, 0);
}
typedef struct {
    _Alignas(64) uint32_t gen;
} AlignedFutexWord;
#endif

typedef struct {
    pthread_mutex_t run_mu;
#ifndef __linux__
    pthread_mutex_t mu;
    pthread_cond_t work_cv;
    pthread_cond_t done_cv;
    uint64_t gen;
    size_t target_workers;
    size_t remaining;
#else
    AlignedFutexWord worker_gen[FILTER_MAX_THREADS];
    _Alignas(64) uint32_t remaining;
#endif
    size_t num_workers;
    PoolTaskFn fn;
    void *ctx;
    _Alignas(64) uint8_t *filter_bufs[FILTER_MAX_THREADS];
    size_t filter_caps[FILTER_MAX_THREADS];
    uint8_t *dir_bufs[FILTER_MAX_THREADS];
} NativePool;

static NativePool g_pool = {
    .run_mu = PTHREAD_MUTEX_INITIALIZER,
#ifndef __linux__
    .mu = PTHREAD_MUTEX_INITIALIZER,
    .work_cv = PTHREAD_COND_INITIALIZER,
    .done_cv = PTHREAD_COND_INITIALIZER,
    .gen = 0,
    .target_workers = 0,
    .remaining = 0,
#else
    .remaining = 0,
#endif
    .num_workers = 0,
    .fn = NULL,
    .ctx = NULL,
};

static size_t max_pool_threads(void) {
    static size_t cached = 0;
    size_t val = __atomic_load_n(&cached, __ATOMIC_ACQUIRE);
    if (val == 0) {
        long cpus = sysconf(_SC_NPROCESSORS_ONLN);
        size_t max_t = cpus > 1 ? (size_t)cpus : 1;
        if (max_t > FILTER_MAX_THREADS) max_t = FILTER_MAX_THREADS;
        __atomic_store_n(&cached, max_t, __ATOMIC_RELEASE);
        return max_t;
    }
    return val;
}

#ifndef __APPLE__
static inline size_t max_file_io_threads(void) {
    return max_pool_threads();
}
#endif

static inline size_t max_dir_threads(void) {
    return max_pool_threads();
}

static inline size_t max_stamp_threads(size_t num_folders) {
    (void)num_folders;
    return max_pool_threads();
}

static size_t dynamic_batch_size(size_t total_items, size_t nthreads) {
    if (nthreads <= 1) return FILTER_BATCH_FILES;
    size_t batch = total_items / (nthreads * 4);
    if (batch < 4) batch = 4;
    if (batch > FILTER_BATCH_FILES) batch = FILTER_BATCH_FILES;
    return batch;
}

#ifdef __linux__
static void *pool_worker_main(void *arg) {
    size_t id = (size_t)(uintptr_t)arg;
    uint32_t seen_gen = 0;
    for (;;) {
        uint32_t cur_gen = __atomic_load_n(&g_pool.worker_gen[id].gen, __ATOMIC_ACQUIRE);
        while (cur_gen == seen_gen) {
            futex_wait(&g_pool.worker_gen[id].gen, cur_gen);
            cur_gen = __atomic_load_n(&g_pool.worker_gen[id].gen, __ATOMIC_ACQUIRE);
        }
        seen_gen = cur_gen;
        PoolTaskFn fn = g_pool.fn;
        void *ctx = g_pool.ctx;
        fn(ctx, id);
        if (__atomic_sub_fetch(&g_pool.remaining, 1, __ATOMIC_ACQ_REL) == 0) {
            futex_wake_one(&g_pool.remaining);
        }
    }
    return NULL;
}

static void pool_run(PoolTaskFn fn, void *ctx, size_t nthreads) {
    if (nthreads <= 1) {
        fn(ctx, SIZE_MAX);
        return;
    }
    if (nthreads > FILTER_MAX_THREADS) nthreads = FILTER_MAX_THREADS;
    pthread_mutex_lock(&g_pool.run_mu);
    size_t want_bg = nthreads - 1;
    while (g_pool.num_workers < want_bg) {
        size_t next_id = g_pool.num_workers + 1;
        __atomic_store_n(&g_pool.worker_gen[next_id].gen, 0u, __ATOMIC_RELAXED);
        pthread_t th;
        pthread_attr_t attr;
        pthread_attr_init(&attr);
        pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
        (void)pthread_attr_setstacksize(&attr, WORKER_STACK_BYTES);
        int rc = pthread_create(&th, &attr, pool_worker_main, (void *)(uintptr_t)next_id);
        pthread_attr_destroy(&attr);
        if (rc != 0) break;
        g_pool.num_workers = next_id;
    }
    size_t bg = want_bg < g_pool.num_workers ? want_bg : g_pool.num_workers;
    if (bg == 0) {
        fn(ctx, 0);
        pthread_mutex_unlock(&g_pool.run_mu);
        return;
    }
    g_pool.fn = fn;
    g_pool.ctx = ctx;
    __atomic_store_n(&g_pool.remaining, (uint32_t)bg, __ATOMIC_RELEASE);
    for (size_t i = 1; i <= bg; i++) {
        __atomic_add_fetch(&g_pool.worker_gen[i].gen, 1u, __ATOMIC_RELEASE);
        futex_wake_one(&g_pool.worker_gen[i].gen);
    }

    fn(ctx, 0);

    uint32_t rem = __atomic_load_n(&g_pool.remaining, __ATOMIC_ACQUIRE);
    while (rem != 0) {
        futex_wait(&g_pool.remaining, rem);
        rem = __atomic_load_n(&g_pool.remaining, __ATOMIC_ACQUIRE);
    }
    pthread_mutex_unlock(&g_pool.run_mu);
}
#else
static void *pool_worker_main(void *arg) {
    size_t id = (size_t)(uintptr_t)arg;
    uint64_t seen_gen = 0;
    for (;;) {
        pthread_mutex_lock(&g_pool.mu);
        while (g_pool.gen == seen_gen || id > g_pool.target_workers) {
            pthread_cond_wait(&g_pool.work_cv, &g_pool.mu);
        }
        seen_gen = g_pool.gen;
        PoolTaskFn fn = g_pool.fn;
        void *ctx = g_pool.ctx;
        pthread_mutex_unlock(&g_pool.mu);

        fn(ctx, id);

        pthread_mutex_lock(&g_pool.mu);
        if (--g_pool.remaining == 0) {
            pthread_cond_signal(&g_pool.done_cv);
        }
        pthread_mutex_unlock(&g_pool.mu);
    }
    return NULL;
}

static void pool_run(PoolTaskFn fn, void *ctx, size_t nthreads) {
    if (nthreads <= 1) {
        fn(ctx, SIZE_MAX);
        return;
    }
    if (nthreads > FILTER_MAX_THREADS) nthreads = FILTER_MAX_THREADS;
    pthread_mutex_lock(&g_pool.run_mu);
    pthread_mutex_lock(&g_pool.mu);
    size_t want_bg = nthreads - 1;
    while (g_pool.num_workers < want_bg) {
        pthread_t th;
        pthread_attr_t attr;
        pthread_attr_init(&attr);
        pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
        (void)pthread_attr_setstacksize(&attr, WORKER_STACK_BYTES);
        size_t next_id = g_pool.num_workers + 1;
        int rc = pthread_create(&th, &attr, pool_worker_main, (void *)(uintptr_t)next_id);
        pthread_attr_destroy(&attr);
        if (rc != 0) break;
        g_pool.num_workers = next_id;
    }
    size_t bg = want_bg < g_pool.num_workers ? want_bg : g_pool.num_workers;
    if (bg == 0) {
        pthread_mutex_unlock(&g_pool.mu);
        fn(ctx, 0);
        pthread_mutex_unlock(&g_pool.run_mu);
        return;
    }
    g_pool.fn = fn;
    g_pool.ctx = ctx;
    g_pool.target_workers = bg;
    g_pool.remaining = bg;
    g_pool.gen++;
    pthread_cond_broadcast(&g_pool.work_cv);
    pthread_mutex_unlock(&g_pool.mu);

    fn(ctx, 0);

    pthread_mutex_lock(&g_pool.mu);
    while (g_pool.remaining > 0) {
        pthread_cond_wait(&g_pool.done_cv, &g_pool.mu);
    }
    pthread_mutex_unlock(&g_pool.mu);
    pthread_mutex_unlock(&g_pool.run_mu);
}
#endif

typedef struct {
    const char *arena;
    char *owned_arena;
    size_t *offsets;
    size_t *lens;
    size_t count;
} PathInput;

static void path_input_free(PathInput *in) {
    free(in->owned_arena);
    free(in->offsets);
    free(in->lens);
}

// Accepts either a NUL-terminated Uint8Array buffer (paths separated by '\0', trailing '\0') or a JS string[].
static bool extract_paths(napi_env env, napi_value arg, bool want_lens, PathInput *out) {
    memset(out, 0, sizeof(*out));
    bool is_ta = false;
    if (napi_is_typedarray(env, arg, &is_ta) == napi_ok && is_ta) {
        napi_typedarray_type type;
        size_t byte_len = 0;
        void *data = NULL;
        if (napi_get_typedarray_info(env, arg, &type, &byte_len, &data, NULL, NULL) != napi_ok ||
            type != napi_uint8_array) {
            return false;
        }
        if (byte_len == 0) return true;
        const char *buf = (const char *)data;
        const char *p = buf;
        const char *end = buf + byte_len;
        size_t cap = byte_len / 32 + 16;
        size_t count = 0;
        size_t *offsets = (size_t *)malloc(cap * sizeof(size_t));
        size_t *lens = want_lens ? (size_t *)malloc(cap * sizeof(size_t)) : NULL;
        if (!offsets || (want_lens && !lens)) {
            free(offsets);
            free(lens);
            return false;
        }
        while (p < end) {
            const char *nul = (const char *)memchr(p, 0, (size_t)(end - p));
            if (!nul) {
                // Require NUL termination for safe C string access.
                free(offsets);
                free(lens);
                return false;
            }
            if (count == cap) {
                size_t next_cap = cap * 2;
                size_t *no = (size_t *)realloc(offsets, next_cap * sizeof(size_t));
                if (!no) {
                    free(offsets);
                    free(lens);
                    return false;
                }
                offsets = no;
                if (want_lens) {
                    size_t *nl = (size_t *)realloc(lens, next_cap * sizeof(size_t));
                    if (!nl) {
                        free(offsets);
                        free(lens);
                        return false;
                    }
                    lens = nl;
                }
                cap = next_cap;
            }
            offsets[count] = (size_t)(p - buf);
            if (want_lens) lens[count] = (size_t)(nul - p);
            count++;
            p = nul + 1;
        }
        out->arena = buf;
        out->count = count;
        out->offsets = offsets;
        out->lens = lens;
        return true;
    }

    bool is_arr = false;
    uint32_t num = 0;
    if (napi_is_array(env, arg, &is_arr) != napi_ok || !is_arr ||
        napi_get_array_length(env, arg, &num) != napi_ok) {
        return false;
    }
    out->count = num;
    if (num == 0) return true;
    out->offsets = (size_t *)malloc(num * sizeof(size_t));
    if (want_lens) out->lens = (size_t *)malloc(num * sizeof(size_t));
    size_t arena_cap = (size_t)num * 96 + 256;
    size_t arena_len = 0;
    out->owned_arena = (char *)malloc(arena_cap);
    if (!out->offsets || !out->owned_arena || (want_lens && !out->lens)) return false;
    for (uint32_t i = 0; i < num; i++) {
        napi_value elem;
        size_t str_len = 0;
        if (napi_get_element(env, arg, i, &elem) != napi_ok ||
            napi_get_value_string_utf8(env, elem, NULL, 0, &str_len) != napi_ok) {
            return false;
        }
        if (arena_len + str_len + 1 > arena_cap) {
            while (arena_len + str_len + 1 > arena_cap) arena_cap *= 2;
            char *grown = (char *)realloc(out->owned_arena, arena_cap);
            if (!grown) return false;
            out->owned_arena = grown;
        }
        out->offsets[i] = arena_len;
        size_t copied = 0;
        if (napi_get_value_string_utf8(env, elem, out->owned_arena + arena_len, str_len + 1, &copied) != napi_ok) {
            return false;
        }
        if (want_lens) out->lens[i] = copied;
        arena_len += copied + 1;
    }
    out->arena = out->owned_arena;
    return true;
}

typedef struct {
    uint8_t *bytes;
    size_t len;
    int32_t pivot;  // Primary rarest byte offset (or -1 if ignore_case & all ASCII letters).
    int32_t pivot2; // Secondary rarest byte offset distinct from pivot, or -1 if nlen < 2.
    uint8_t mask1;  // 0x20 if ignore_case && pivot is ASCII letter, else 0x00.
    uint8_t mask2;  // 0x20 if ignore_case && pivot2 is ASCII letter, else 0x00.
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
    size_t batch_size;
    time_t now_sec;
    size_t enough; // files with a needle after which no more files are taken; 0: all files
    size_t found;
    _Alignas(64) size_t next_idx;
} FilterContext;

static inline bool ascii_ieq(const uint8_t *p, const uint8_t *needle_lower, size_t nlen) {
    for (size_t k = 0; k < nlen; k++) {
        uint8_t c = p[k];
        if (c >= 'A' && c <= 'Z') c += 32;
        if (c != needle_lower[k]) return false;
    }
    return true;
}

// Approximate byte rarity score (higher = rarer in source code) for choosing pivot bytes.
static uint8_t byte_rarity(uint8_t b) {
    if (b >= 0x80) return 250;
    if (b < 0x20 || b == 0x7f) return 240;
    if (b >= 'A' && b <= 'Z') return 200;
    if (b >= '0' && b <= '9') return 170;
    switch (b) {
        case ' ': case '\n': case '\t': return 1;
        case 'e': case 't': case 'a': case 'o': case 'i': case 'n': case 's': case 'r': return 10;
        case 'h': case 'l': case 'd': case 'c': case 'u': case 'm': case 'p': case 'f': return 30;
        case 'g': case 'w': case 'y': case 'b': case 'v': case 'k': return 60;
        case 'x': case 'j': case 'q': case 'z': return 150;
        case '.': case ',': case ';': case '(': case ')': case '{': case '}': case '/': case '"': case '\'': return 20;
        default: return 120;
    }
}

static bool prepare_filter_needle(const uint8_t *src, size_t nlen, bool ignore_case, FilterNeedle *out) {
    if (nlen == 0) return false;
    uint8_t *copy = (uint8_t *)malloc(nlen);
    if (!copy) return false;
    memcpy(copy, src, nlen);

    int32_t piv1 = 0;
    int32_t piv2 = -1;
    uint8_t r1 = 0, r2 = 0;
    bool has_non_alpha = false;
    if (ignore_case) {
        for (size_t j = 0; j < nlen; j++) {
            uint8_t c = copy[j];
            if (c >= 0x80) {
                free(copy);
                return false;
            }
            if (c >= 'A' && c <= 'Z') {
                c += 32;
                copy[j] = c;
            }
            bool is_alpha = (c >= 'a' && c <= 'z');
            // Boost non-alpha bytes so exact memchr pivot is preferred when present.
            uint8_t r = byte_rarity(c);
            if (!is_alpha) {
                has_non_alpha = true;
                r = r < 220 ? (uint8_t)(r + 30) : r;
            }
            if (j == 0 || r > r1) {
                if (j > 0) {
                    piv2 = piv1;
                    r2 = r1;
                }
                piv1 = (int32_t)j;
                r1 = r;
            } else if (piv2 < 0 || r > r2) {
                piv2 = (int32_t)j;
                r2 = r;
            }
        }
    } else {
        for (size_t j = 0; j < nlen; j++) {
            uint8_t r = byte_rarity(copy[j]);
            if (j == 0 || r > r1) {
                if (j > 0) {
                    piv2 = piv1;
                    r2 = r1;
                }
                piv1 = (int32_t)j;
                r1 = r;
            } else if (piv2 < 0 || r > r2) {
                piv2 = (int32_t)j;
                r2 = r;
            }
        }
    }

    out->bytes = copy;
    out->len = nlen;
    if (ignore_case && !has_non_alpha) {
        out->pivot = piv1;
        out->mask1 = 0x20;
    } else {
        out->pivot = piv1;
        out->mask1 = (ignore_case && copy[piv1] >= 'a' && copy[piv1] <= 'z') ? 0x20 : 0x00;
    }
    out->pivot2 = piv2;
    out->mask2 = (piv2 >= 0 && ignore_case && copy[piv2] >= 'a' && copy[piv2] <= 'z') ? 0x20 : 0x00;
    return true;
}

static inline int open_readonly_noatime(const char *path, int extra_flags, uint32_t *eperm_count) {
#if defined(__linux__) && defined(O_NOATIME)
    if (!eperm_count || *eperm_count < 8) {
        int fd = open(path, O_RDONLY | O_CLOEXEC | O_NOATIME | extra_flags);
        if (fd >= 0) return fd;
        if (errno != EPERM) return -1;
        if (eperm_count) (*eperm_count)++;
    }
#else
    (void)eperm_count;
#endif
    return open(path, O_RDONLY | O_CLOEXEC | extra_flags);
}

static size_t find_exact_scalar(const uint8_t *data, size_t len, const FilterNeedle *n) {
    size_t nlen = n->len;
    if (nlen == 0) return 0;
    if (nlen > len) return SIZE_MAX;
    const uint8_t *needle = n->bytes;
    if (nlen == 1) {
        const uint8_t *hit = (const uint8_t *)memchr(data, needle[0], len);
        return hit ? (size_t)(hit - data) : SIZE_MAX;
    }
    size_t piv = (size_t)(n->pivot >= 0 ? n->pivot : 0);
    uint8_t pb = needle[piv];
    uint8_t first = needle[0];
    uint8_t last = needle[nlen - 1];
#if defined(__ARM_NEON) || defined(__aarch64__)
    if (n->pivot2 >= 0 && len >= nlen + 16) {
        size_t piv2 = (size_t)n->pivot2;
        uint8_t pb2 = needle[piv2];
        size_t limit = len - nlen + 1;
        size_t i = 0;
        uint8x16_t vp1 = vdupq_n_u8(pb);
        uint8x16_t vp2 = vdupq_n_u8(pb2);
        while (i + 64 <= limit) {
            uint8x16_t eq0 = vandq_u8(vceqq_u8(vld1q_u8(data + i + piv), vp1), vceqq_u8(vld1q_u8(data + i + piv2), vp2));
            uint8x16_t eq1 = vandq_u8(vceqq_u8(vld1q_u8(data + i + 16 + piv), vp1), vceqq_u8(vld1q_u8(data + i + 16 + piv2), vp2));
            uint8x16_t eq2 = vandq_u8(vceqq_u8(vld1q_u8(data + i + 32 + piv), vp1), vceqq_u8(vld1q_u8(data + i + 32 + piv2), vp2));
            uint8x16_t eq3 = vandq_u8(vceqq_u8(vld1q_u8(data + i + 48 + piv), vp1), vceqq_u8(vld1q_u8(data + i + 48 + piv2), vp2));
            uint8x16_t any = vorrq_u8(vorrq_u8(eq0, eq1), vorrq_u8(eq2, eq3));
            if (vmaxvq_u8(any) != 0) {
                uint8x16_t eqs[4] = { eq0, eq1, eq2, eq3 };
                for (size_t b = 0; b < 4; b++) {
                    uint64_t mask = neon_movemask_nibble(eqs[b]);
                    while (mask) {
                        uint32_t lane = (uint32_t)(__builtin_ctzll(mask) >> 2);
                        size_t pos = i + (b << 4) + lane;
                        const uint8_t *cand = data + pos;
                        if (cand[0] == first && cand[nlen - 1] == last &&
                            (nlen <= 2 || memcmp(cand + 1, needle + 1, nlen - 2) == 0)) {
                            return pos;
                        }
                        mask &= ~(0xFULL << (lane << 2));
                    }
                }
            }
            i += 64;
        }
        while (i + 16 <= limit) {
            uint8x16_t c1 = vld1q_u8(data + i + piv);
            uint8x16_t c2 = vld1q_u8(data + i + piv2);
            uint8x16_t eq = vandq_u8(vceqq_u8(c1, vp1), vceqq_u8(c2, vp2));
            if (vmaxvq_u8(eq) != 0) {
                uint64_t mask = neon_movemask_nibble(eq);
                while (mask) {
                    uint32_t lane = (uint32_t)(__builtin_ctzll(mask) >> 2);
                    const uint8_t *cand = data + i + lane;
                    if (cand[0] == first && cand[nlen - 1] == last &&
                        (nlen <= 2 || memcmp(cand + 1, needle + 1, nlen - 2) == 0)) {
                        return i + lane;
                    }
                    mask &= ~(0xFULL << (lane << 2));
                }
            }
            i += 16;
        }
        for (; i < limit; i++) {
            const uint8_t *cand = data + i;
            if (cand[piv] == pb && cand[piv2] == pb2 && cand[0] == first && cand[nlen - 1] == last &&
                (nlen <= 2 || memcmp(cand + 1, needle + 1, nlen - 2) == 0)) {
                return i;
            }
        }
        return SIZE_MAX;
    }
#endif
    const uint8_t *p = data + piv;
    const uint8_t *end = data + (len - nlen) + piv + 1;
    while (p < end) {
        const uint8_t *hit = (const uint8_t *)memchr(p, pb, (size_t)(end - p));
        if (!hit) return SIZE_MAX;
        const uint8_t *cand = hit - piv;
        if (cand[0] == first && cand[nlen - 1] == last && (nlen <= 2 || memcmp(cand + 1, needle + 1, nlen - 2) == 0)) {
            return (size_t)(cand - data);
        }
        p = hit + 1;
    }
    return SIZE_MAX;
}

static size_t find_icase_scalar(const uint8_t *data, size_t len, const FilterNeedle *n) {
    size_t nlen = n->len;
    if (nlen == 0) return 0;
    if (nlen > len) return SIZE_MAX;
    const uint8_t *needle = n->bytes;
    size_t piv = (size_t)n->pivot;
    uint8_t pb = needle[piv];
    size_t limit = len - nlen + 1;
    size_t i = 0;
#if defined(__ARM_NEON) || defined(__aarch64__)
    if (n->pivot2 >= 0 && limit >= 16) {
        size_t piv2 = (size_t)n->pivot2;
        uint8_t m1 = n->mask1;
        uint8_t m2 = n->mask2;
        uint8_t pb2 = needle[piv2];
        uint8x16_t vm1 = vdupq_n_u8(m1);
        uint8x16_t vm2 = vdupq_n_u8(m2);
        uint8x16_t vp1 = vdupq_n_u8(pb);
        uint8x16_t vp2 = vdupq_n_u8(pb2);
        while (i + 64 <= limit) {
            uint8x16_t eq0 = vandq_u8(
                vceqq_u8(vorrq_u8(vld1q_u8(data + i + piv), vm1), vp1),
                vceqq_u8(vorrq_u8(vld1q_u8(data + i + piv2), vm2), vp2));
            uint8x16_t eq1 = vandq_u8(
                vceqq_u8(vorrq_u8(vld1q_u8(data + i + 16 + piv), vm1), vp1),
                vceqq_u8(vorrq_u8(vld1q_u8(data + i + 16 + piv2), vm2), vp2));
            uint8x16_t eq2 = vandq_u8(
                vceqq_u8(vorrq_u8(vld1q_u8(data + i + 32 + piv), vm1), vp1),
                vceqq_u8(vorrq_u8(vld1q_u8(data + i + 32 + piv2), vm2), vp2));
            uint8x16_t eq3 = vandq_u8(
                vceqq_u8(vorrq_u8(vld1q_u8(data + i + 48 + piv), vm1), vp1),
                vceqq_u8(vorrq_u8(vld1q_u8(data + i + 48 + piv2), vm2), vp2));
            uint8x16_t any = vorrq_u8(vorrq_u8(eq0, eq1), vorrq_u8(eq2, eq3));
            if (vmaxvq_u8(any) != 0) {
                uint8x16_t eqs[4] = { eq0, eq1, eq2, eq3 };
                for (size_t b = 0; b < 4; b++) {
                    uint64_t mask = neon_movemask_nibble(eqs[b]);
                    while (mask) {
                        uint32_t lane = (uint32_t)(__builtin_ctzll(mask) >> 2);
                        size_t pos = i + (b << 4) + lane;
                        if (ascii_ieq(data + pos, needle, nlen)) return pos;
                        mask &= ~(0xFULL << (lane << 2));
                    }
                }
            }
            i += 64;
        }
        while (i + 16 <= limit) {
            uint8x16_t c1 = vld1q_u8(data + i + piv);
            uint8x16_t c2 = vld1q_u8(data + i + piv2);
            uint8x16_t eq = vandq_u8(vceqq_u8(vorrq_u8(c1, vm1), vp1), vceqq_u8(vorrq_u8(c2, vm2), vp2));
            if (vmaxvq_u8(eq) != 0) {
                uint64_t mask = neon_movemask_nibble(eq);
                while (mask) {
                    uint32_t lane = (uint32_t)(__builtin_ctzll(mask) >> 2);
                    if (ascii_ieq(data + i + lane, needle, nlen)) return i + lane;
                    mask &= ~(0xFULL << (lane << 2));
                }
            }
            i += 16;
        }
        for (; i < limit; i++) {
            if ((data[i + piv] | m1) == pb && (data[i + piv2] | m2) == pb2 && ascii_ieq(data + i, needle, nlen)) {
                return i;
            }
        }
        return SIZE_MAX;
    }
#endif
    if (n->mask1 == 0) {
        const uint8_t *p = data + piv;
        const uint8_t *end = data + (len - nlen) + piv + 1;
        while (p < end) {
            const uint8_t *hit = (const uint8_t *)memchr(p, pb, (size_t)(end - p));
            if (!hit) return SIZE_MAX;
            const uint8_t *cand = hit - piv;
            if (ascii_ieq(cand, needle, nlen)) return (size_t)(cand - data);
            p = hit + 1;
        }
        return SIZE_MAX;
    }
#if defined(__ARM_NEON) || defined(__aarch64__)
    {
        uint8x16_t v_mask = vdupq_n_u8(0x20);
        uint8x16_t v_first = vdupq_n_u8(pb);
        while (i + 16 <= limit) {
            uint8x16_t chunk = vld1q_u8(data + i + piv);
            uint8x16_t eq = vceqq_u8(vorrq_u8(chunk, v_mask), v_first);
            if (vmaxvq_u8(eq) != 0) {
                uint64_t mask = neon_movemask_nibble(eq);
                while (mask) {
                    uint32_t lane = (uint32_t)(__builtin_ctzll(mask) >> 2);
                    if (nlen == 1 || ascii_ieq(data + i + lane, needle, nlen)) return i + lane;
                    mask &= ~(0xFULL << (lane << 2));
                }
            }
            i += 16;
        }
    }
#endif
    for (; i < limit; i++) {
        if ((data[i + piv] | 0x20) == pb && (nlen == 1 || ascii_ieq(data + i, needle, nlen))) {
            return i;
        }
    }
    return SIZE_MAX;
}

#ifdef PIBOLT_X86_DISPATCH
static size_t (*g_find_exact_fn)(const uint8_t *, size_t, const FilterNeedle *) = find_exact_scalar;
static size_t (*g_find_icase_fn)(const uint8_t *, size_t, const FilterNeedle *) = find_icase_scalar;

static __attribute__((noinline, target("sse2"))) size_t find_exact_sse2(const uint8_t *data, size_t len, const FilterNeedle *n) {
    size_t nlen = n->len;
    if (nlen == 0) return 0;
    if (nlen > len) return SIZE_MAX;
    if (nlen == 1 || n->pivot2 < 0) return find_exact_scalar(data, len, n);
    const uint8_t *needle = n->bytes;
    size_t piv1 = (size_t)n->pivot;
    size_t piv2 = (size_t)n->pivot2;
    size_t limit = len - nlen + 1;
    __m128i vp1 = _mm_set1_epi8((char)needle[piv1]);
    __m128i vp2 = _mm_set1_epi8((char)needle[piv2]);
    size_t i = 0;
    while (i + 16 <= limit) {
        __m128i c1 = _mm_loadu_si128((const __m128i *)(data + i + piv1));
        __m128i c2 = _mm_loadu_si128((const __m128i *)(data + i + piv2));
        uint32_t mask = (uint32_t)_mm_movemask_epi8(_mm_and_si128(_mm_cmpeq_epi8(c1, vp1), _mm_cmpeq_epi8(c2, vp2)));
        while (mask) {
            uint32_t bit = (uint32_t)__builtin_ctz(mask);
            if (nlen <= 2 || memcmp(data + i + bit, needle, nlen) == 0) return i + bit;
            mask &= mask - 1;
        }
        i += 16;
    }
    if (i < limit) {
        size_t tail = find_exact_scalar(data + i, len - i, n);
        return tail == SIZE_MAX ? SIZE_MAX : i + tail;
    }
    return SIZE_MAX;
}

static __attribute__((noinline, target("avx2,bmi,bmi2,popcnt"))) size_t find_exact_avx2(const uint8_t *data, size_t len, const FilterNeedle *n) {
    size_t nlen = n->len;
    if (nlen == 0) return 0;
    if (nlen > len) return SIZE_MAX;
    if (nlen == 1 || n->pivot2 < 0) return find_exact_scalar(data, len, n);
    const uint8_t *needle = n->bytes;
    size_t piv1 = (size_t)n->pivot;
    size_t piv2 = (size_t)n->pivot2;
    size_t limit = len - nlen + 1;
    __m256i vp1 = _mm256_set1_epi8((char)needle[piv1]);
    __m256i vp2 = _mm256_set1_epi8((char)needle[piv2]);
    size_t i = 0;
    while (i + 64 <= limit) {
        __m256i eq0 = _mm256_and_si256(
            _mm256_cmpeq_epi8(_mm256_loadu_si256((const __m256i *)(data + i + piv1)), vp1),
            _mm256_cmpeq_epi8(_mm256_loadu_si256((const __m256i *)(data + i + piv2)), vp2));
        __m256i eq1 = _mm256_and_si256(
            _mm256_cmpeq_epi8(_mm256_loadu_si256((const __m256i *)(data + i + 32 + piv1)), vp1),
            _mm256_cmpeq_epi8(_mm256_loadu_si256((const __m256i *)(data + i + 32 + piv2)), vp2));
        if (_mm256_movemask_epi8(_mm256_or_si256(eq0, eq1)) != 0) {
            uint32_t m0 = (uint32_t)_mm256_movemask_epi8(eq0);
            while (m0) {
                uint32_t bit = (uint32_t)__builtin_ctz(m0);
                if (nlen <= 2 || memcmp(data + i + bit, needle, nlen) == 0) return i + bit;
                m0 &= m0 - 1;
            }
            uint32_t m1 = (uint32_t)_mm256_movemask_epi8(eq1);
            while (m1) {
                uint32_t bit = (uint32_t)__builtin_ctz(m1);
                if (nlen <= 2 || memcmp(data + i + 32 + bit, needle, nlen) == 0) return i + 32 + bit;
                m1 &= m1 - 1;
            }
        }
        i += 64;
    }
    while (i + 32 <= limit) {
        __m256i c1 = _mm256_loadu_si256((const __m256i *)(data + i + piv1));
        __m256i c2 = _mm256_loadu_si256((const __m256i *)(data + i + piv2));
        uint32_t mask = (uint32_t)_mm256_movemask_epi8(_mm256_and_si256(_mm256_cmpeq_epi8(c1, vp1), _mm256_cmpeq_epi8(c2, vp2)));
        while (mask) {
            uint32_t bit = (uint32_t)__builtin_ctz(mask);
            if (nlen <= 2 || memcmp(data + i + bit, needle, nlen) == 0) return i + bit;
            mask &= mask - 1;
        }
        i += 32;
    }
    if (i < limit) {
        size_t tail = find_exact_scalar(data + i, len - i, n);
        return tail == SIZE_MAX ? SIZE_MAX : i + tail;
    }
    return SIZE_MAX;
}

#ifdef PIBOLT_HAVE_AVX512BW
static __attribute__((noinline, target("avx512f,avx512bw,bmi,bmi2,popcnt"))) size_t find_exact_avx512bw(const uint8_t *data, size_t len, const FilterNeedle *n) {
    if (len < 256) return find_exact_avx2(data, len, n);
    size_t nlen = n->len;
    if (nlen == 0) return 0;
    if (nlen > len) return SIZE_MAX;
    if (nlen == 1 || n->pivot2 < 0) return find_exact_scalar(data, len, n);
    const uint8_t *needle = n->bytes;
    size_t piv1 = (size_t)n->pivot;
    size_t piv2 = (size_t)n->pivot2;
    size_t limit = len - nlen + 1;
    __m512i vp1 = _mm512_set1_epi8((char)needle[piv1]);
    __m512i vp2 = _mm512_set1_epi8((char)needle[piv2]);
    size_t i = 0;
    while (i + 128 <= limit) {
        uint64_t m0 = (uint64_t)(
            _mm512_cmpeq_epi8_mask(_mm512_loadu_si512((const void *)(data + i + piv1)), vp1) &
            _mm512_cmpeq_epi8_mask(_mm512_loadu_si512((const void *)(data + i + piv2)), vp2));
        uint64_t m1 = (uint64_t)(
            _mm512_cmpeq_epi8_mask(_mm512_loadu_si512((const void *)(data + i + 64 + piv1)), vp1) &
            _mm512_cmpeq_epi8_mask(_mm512_loadu_si512((const void *)(data + i + 64 + piv2)), vp2));
        if ((m0 | m1) != 0) {
            while (m0) {
                uint32_t bit = (uint32_t)__builtin_ctzll(m0);
                if (nlen <= 2 || memcmp(data + i + bit, needle, nlen) == 0) return i + bit;
                m0 &= m0 - 1;
            }
            while (m1) {
                uint32_t bit = (uint32_t)__builtin_ctzll(m1);
                if (nlen <= 2 || memcmp(data + i + 64 + bit, needle, nlen) == 0) return i + 64 + bit;
                m1 &= m1 - 1;
            }
        }
        i += 128;
    }
    while (i + 64 <= limit) {
        __m512i c1 = _mm512_loadu_si512((const void *)(data + i + piv1));
        __m512i c2 = _mm512_loadu_si512((const void *)(data + i + piv2));
        uint64_t mask = (uint64_t)(_mm512_cmpeq_epi8_mask(c1, vp1) & _mm512_cmpeq_epi8_mask(c2, vp2));
        while (mask) {
            uint32_t bit = (uint32_t)__builtin_ctzll(mask);
            if (nlen <= 2 || memcmp(data + i + bit, needle, nlen) == 0) return i + bit;
            mask &= mask - 1;
        }
        i += 64;
    }
    if (i < limit) {
        size_t tail = find_exact_avx2(data + i, len - i, n);
        return tail == SIZE_MAX ? SIZE_MAX : i + tail;
    }
    return SIZE_MAX;
}
#endif

static __attribute__((noinline, target("sse2"))) size_t find_icase_sse2(const uint8_t *data, size_t len, const FilterNeedle *n) {
    size_t nlen = n->len;
    if (nlen == 0) return 0;
    if (nlen > len) return SIZE_MAX;
    const uint8_t *needle = n->bytes;
    size_t piv1 = (size_t)n->pivot;
    size_t limit = len - nlen + 1;
    size_t i = 0;
    __m128i vm1 = _mm_set1_epi8((char)n->mask1);
    __m128i vp1 = _mm_set1_epi8((char)needle[piv1]);
    if (n->pivot2 >= 0) {
        size_t piv2 = (size_t)n->pivot2;
        __m128i vm2 = _mm_set1_epi8((char)n->mask2);
        __m128i vp2 = _mm_set1_epi8((char)needle[piv2]);
        while (i + 16 <= limit) {
            __m128i c1 = _mm_loadu_si128((const __m128i *)(data + i + piv1));
            __m128i c2 = _mm_loadu_si128((const __m128i *)(data + i + piv2));
            __m128i eq1 = _mm_cmpeq_epi8(_mm_or_si128(c1, vm1), vp1);
            __m128i eq2 = _mm_cmpeq_epi8(_mm_or_si128(c2, vm2), vp2);
            uint32_t mask = (uint32_t)_mm_movemask_epi8(_mm_and_si128(eq1, eq2));
            while (mask) {
                uint32_t bit = (uint32_t)__builtin_ctz(mask);
                if (nlen <= 2 || ascii_ieq(data + i + bit, needle, nlen)) return i + bit;
                mask &= mask - 1;
            }
            i += 16;
        }
    } else {
        while (i + 16 <= limit) {
            __m128i c1 = _mm_loadu_si128((const __m128i *)(data + i + piv1));
            uint32_t mask = (uint32_t)_mm_movemask_epi8(_mm_cmpeq_epi8(_mm_or_si128(c1, vm1), vp1));
            while (mask) {
                uint32_t bit = (uint32_t)__builtin_ctz(mask);
                if (nlen == 1 || ascii_ieq(data + i + bit, needle, nlen)) return i + bit;
                mask &= mask - 1;
            }
            i += 16;
        }
    }
    if (i < limit) {
        size_t tail = find_icase_scalar(data + i, len - i, n);
        return tail == SIZE_MAX ? SIZE_MAX : i + tail;
    }
    return SIZE_MAX;
}

static __attribute__((noinline, target("avx2,bmi,bmi2,popcnt"))) size_t find_icase_avx2(const uint8_t *data, size_t len, const FilterNeedle *n) {
    size_t nlen = n->len;
    if (nlen == 0) return 0;
    if (nlen > len) return SIZE_MAX;
    const uint8_t *needle = n->bytes;
    size_t piv1 = (size_t)n->pivot;
    size_t limit = len - nlen + 1;
    size_t i = 0;
    __m256i vm1 = _mm256_set1_epi8((char)n->mask1);
    __m256i vp1 = _mm256_set1_epi8((char)needle[piv1]);
    if (n->pivot2 >= 0) {
        size_t piv2 = (size_t)n->pivot2;
        __m256i vm2 = _mm256_set1_epi8((char)n->mask2);
        __m256i vp2 = _mm256_set1_epi8((char)needle[piv2]);
        while (i + 64 <= limit) {
            __m256i a1 = _mm256_loadu_si256((const __m256i *)(data + i + piv1));
            __m256i a2 = _mm256_loadu_si256((const __m256i *)(data + i + piv2));
            __m256i b1 = _mm256_loadu_si256((const __m256i *)(data + i + 32 + piv1));
            __m256i b2 = _mm256_loadu_si256((const __m256i *)(data + i + 32 + piv2));
            __m256i hit_a = _mm256_and_si256(
                _mm256_cmpeq_epi8(_mm256_or_si256(a1, vm1), vp1),
                _mm256_cmpeq_epi8(_mm256_or_si256(a2, vm2), vp2)
            );
            __m256i hit_b = _mm256_and_si256(
                _mm256_cmpeq_epi8(_mm256_or_si256(b1, vm1), vp1),
                _mm256_cmpeq_epi8(_mm256_or_si256(b2, vm2), vp2)
            );
            if (__builtin_expect(_mm256_movemask_epi8(_mm256_or_si256(hit_a, hit_b)) != 0, 0)) {
                uint32_t ma = (uint32_t)_mm256_movemask_epi8(hit_a);
                while (ma) {
                    uint32_t bit = (uint32_t)__builtin_ctz(ma);
                    if (nlen <= 2 || ascii_ieq(data + i + bit, needle, nlen)) return i + bit;
                    ma &= ma - 1;
                }
                uint32_t mb = (uint32_t)_mm256_movemask_epi8(hit_b);
                while (mb) {
                    uint32_t bit = (uint32_t)__builtin_ctz(mb);
                    if (nlen <= 2 || ascii_ieq(data + i + 32 + bit, needle, nlen)) return i + 32 + bit;
                    mb &= mb - 1;
                }
            }
            i += 64;
        }
        while (i + 32 <= limit) {
            __m256i c1 = _mm256_loadu_si256((const __m256i *)(data + i + piv1));
            __m256i c2 = _mm256_loadu_si256((const __m256i *)(data + i + piv2));
            __m256i eq1 = _mm256_cmpeq_epi8(_mm256_or_si256(c1, vm1), vp1);
            __m256i eq2 = _mm256_cmpeq_epi8(_mm256_or_si256(c2, vm2), vp2);
            uint32_t mask = (uint32_t)_mm256_movemask_epi8(_mm256_and_si256(eq1, eq2));
            while (mask) {
                uint32_t bit = (uint32_t)__builtin_ctz(mask);
                if (nlen <= 2 || ascii_ieq(data + i + bit, needle, nlen)) return i + bit;
                mask &= mask - 1;
            }
            i += 32;
        }
    } else {
        while (i + 32 <= limit) {
            __m256i c1 = _mm256_loadu_si256((const __m256i *)(data + i + piv1));
            uint32_t mask = (uint32_t)_mm256_movemask_epi8(_mm256_cmpeq_epi8(_mm256_or_si256(c1, vm1), vp1));
            while (mask) {
                uint32_t bit = (uint32_t)__builtin_ctz(mask);
                if (nlen == 1 || ascii_ieq(data + i + bit, needle, nlen)) return i + bit;
                mask &= mask - 1;
            }
            i += 32;
        }
    }
    if (i < limit) {
        size_t tail = find_icase_scalar(data + i, len - i, n);
        return tail == SIZE_MAX ? SIZE_MAX : i + tail;
    }
    return SIZE_MAX;
}

#ifdef PIBOLT_HAVE_AVX512BW
static __attribute__((noinline, target("avx512f,avx512bw,bmi,bmi2,popcnt"))) size_t find_icase_avx512bw(const uint8_t *data, size_t len, const FilterNeedle *n) {
    if (len < 256) return find_icase_avx2(data, len, n);
    size_t nlen = n->len;
    if (nlen == 0) return 0;
    if (nlen > len) return SIZE_MAX;
    const uint8_t *needle = n->bytes;
    size_t piv1 = (size_t)n->pivot;
    size_t limit = len - nlen + 1;
    size_t i = 0;
    __m512i vm1 = _mm512_set1_epi8((char)n->mask1);
    __m512i vp1 = _mm512_set1_epi8((char)needle[piv1]);
    if (n->pivot2 >= 0) {
        size_t piv2 = (size_t)n->pivot2;
        __m512i vm2 = _mm512_set1_epi8((char)n->mask2);
        __m512i vp2 = _mm512_set1_epi8((char)needle[piv2]);
        while (i + 128 <= limit) {
            __m512i a1 = _mm512_loadu_si512((const void *)(data + i + piv1));
            __m512i a2 = _mm512_loadu_si512((const void *)(data + i + piv2));
            __m512i b1 = _mm512_loadu_si512((const void *)(data + i + 64 + piv1));
            __m512i b2 = _mm512_loadu_si512((const void *)(data + i + 64 + piv2));
            uint64_t ma = (uint64_t)(
                _mm512_cmpeq_epi8_mask(_mm512_or_si512(a1, vm1), vp1) &
                _mm512_cmpeq_epi8_mask(_mm512_or_si512(a2, vm2), vp2)
            );
            uint64_t mb = (uint64_t)(
                _mm512_cmpeq_epi8_mask(_mm512_or_si512(b1, vm1), vp1) &
                _mm512_cmpeq_epi8_mask(_mm512_or_si512(b2, vm2), vp2)
            );
            if (__builtin_expect((ma | mb) != 0, 0)) {
                while (ma) {
                    uint32_t bit = (uint32_t)__builtin_ctzll(ma);
                    if (nlen <= 2 || ascii_ieq(data + i + bit, needle, nlen)) return i + bit;
                    ma &= ma - 1;
                }
                while (mb) {
                    uint32_t bit = (uint32_t)__builtin_ctzll(mb);
                    if (nlen <= 2 || ascii_ieq(data + i + 64 + bit, needle, nlen)) return i + 64 + bit;
                    mb &= mb - 1;
                }
            }
            i += 128;
        }
        while (i + 64 <= limit) {
            __m512i c1 = _mm512_loadu_si512((const void *)(data + i + piv1));
            __m512i c2 = _mm512_loadu_si512((const void *)(data + i + piv2));
            __mmask64 m1 = _mm512_cmpeq_epi8_mask(_mm512_or_si512(c1, vm1), vp1);
            __mmask64 m2 = _mm512_cmpeq_epi8_mask(_mm512_or_si512(c2, vm2), vp2);
            uint64_t mask = (uint64_t)(m1 & m2);
            while (mask) {
                uint32_t bit = (uint32_t)__builtin_ctzll(mask);
                if (nlen <= 2 || ascii_ieq(data + i + bit, needle, nlen)) return i + bit;
                mask &= mask - 1;
            }
            i += 64;
        }
    } else {
        while (i + 64 <= limit) {
            __m512i c1 = _mm512_loadu_si512((const void *)(data + i + piv1));
            uint64_t mask = (uint64_t)_mm512_cmpeq_epi8_mask(_mm512_or_si512(c1, vm1), vp1);
            while (mask) {
                uint32_t bit = (uint32_t)__builtin_ctzll(mask);
                if (nlen == 1 || ascii_ieq(data + i + bit, needle, nlen)) return i + bit;
                mask &= mask - 1;
            }
            i += 64;
        }
    }
    if (i < limit) {
        size_t tail = find_icase_avx2(data + i, len - i, n);
        return tail == SIZE_MAX ? SIZE_MAX : i + tail;
    }
    return SIZE_MAX;
}
#endif

static inline size_t find_exact(const uint8_t *data, size_t len, const FilterNeedle *n) {
    return g_find_exact_fn(data, len, n);
}
static inline size_t find_icase(const uint8_t *data, size_t len, const FilterNeedle *n) {
    return g_find_icase_fn(data, len, n);
}
#else
static inline size_t find_exact(const uint8_t *data, size_t len, const FilterNeedle *n) {
    return find_exact_scalar(data, len, n);
}
static inline size_t find_icase(const uint8_t *data, size_t len, const FilterNeedle *n) {
    return find_icase_scalar(data, len, n);
}
#endif

static inline bool contains_exact(const uint8_t *data, size_t len, const FilterNeedle *n) {
    return find_exact(data, len, n) != SIZE_MAX;
}
static inline bool contains_icase(const uint8_t *data, size_t len, const FilterNeedle *n) {
    return find_icase(data, len, n) != SIZE_MAX;
}

typedef enum {
    READ_SCAN_EMPTY = 0,
    READ_SCAN_OK = 1,
    READ_SCAN_FALLBACK = 2,
} ReadScanStatus;

#ifdef __APPLE__
// Bounded, scan-resistant, stat()-validated 2-strike file-content cache for macOS where XNU open()+close() is ~9x
// slower than stat(). Hash lookup runs before any syscall so cold misses and uncached files pay zero extra stat(),
// and once a shard hits its byte budget it stops admitting rather than LRU-thrashing on large repo/node_modules scans.
#define FCACHE_SHARDS 16
#define FCACHE_BUCKETS 2048
#define FCACHE_SEEN_SLOTS 4096
#define FCACHE_MAX_FILE_BYTES (256 * 1024)
#define FCACHE_SHARD_MAX_BYTES (6 * 1024 * 1024)
#define FCACHE_SHARD_META_MAX_BYTES (1 * 1024 * 1024)
#define FCACHE_FLAG_HAS_NUL 1u
#define FCACHE_FLAG_UTF16 2u

typedef struct FCacheEntry {
    uint64_t hash;
    char *path;
    dev_t dev;
    ino_t ino;
    off_t file_size;
    time_t mtime_sec;
    long mtime_nsec;
    time_t ctime_sec;
    long ctime_nsec;
    uint8_t *data;
    size_t len;
    uint32_t refs;
    uint8_t flags;
    bool evicted;
    struct FCacheEntry *bucket_next;
} FCacheEntry;

typedef struct {
    pthread_mutex_t mu;
    FCacheEntry *buckets[FCACHE_BUCKETS];
    size_t bytes;
    size_t meta_bytes;
    uint32_t count;
    uint64_t seen[FCACHE_SEEN_SLOTS];
} FCacheShard;

static FCacheShard g_fcache[FCACHE_SHARDS] = {
    { .mu = PTHREAD_MUTEX_INITIALIZER }, { .mu = PTHREAD_MUTEX_INITIALIZER },
    { .mu = PTHREAD_MUTEX_INITIALIZER }, { .mu = PTHREAD_MUTEX_INITIALIZER },
    { .mu = PTHREAD_MUTEX_INITIALIZER }, { .mu = PTHREAD_MUTEX_INITIALIZER },
    { .mu = PTHREAD_MUTEX_INITIALIZER }, { .mu = PTHREAD_MUTEX_INITIALIZER },
    { .mu = PTHREAD_MUTEX_INITIALIZER }, { .mu = PTHREAD_MUTEX_INITIALIZER },
    { .mu = PTHREAD_MUTEX_INITIALIZER }, { .mu = PTHREAD_MUTEX_INITIALIZER },
    { .mu = PTHREAD_MUTEX_INITIALIZER }, { .mu = PTHREAD_MUTEX_INITIALIZER },
    { .mu = PTHREAD_MUTEX_INITIALIZER }, { .mu = PTHREAD_MUTEX_INITIALIZER },
};

static inline uint64_t fcache_hash_path(const char *path) {
    uint64_t h = 14695981039346656037ULL;
    for (const unsigned char *p = (const unsigned char *)path; *p; p++) {
        h ^= (uint64_t)(*p);
        h *= 1099511628211ULL;
    }
    return h ? h : 1ULL;
}

static inline size_t fcache_entry_bytes(const FCacheEntry *e) {
    return sizeof(FCacheEntry) + e->len + strlen(e->path) + 1;
}

static void fcache_entry_free(FCacheEntry *e) {
    free(e->path);
    free(e->data);
    free(e);
}

static void fcache_unlink_entry(FCacheShard *s, FCacheEntry *e) {
    if (e->evicted) return;
    size_t b = (size_t)((e->hash >> 4) & (FCACHE_BUCKETS - 1));
    FCacheEntry **pp = &s->buckets[b];
    while (*pp) {
        if (*pp == e) {
            *pp = e->bucket_next;
            e->bucket_next = NULL;
            break;
        }
        pp = &(*pp)->bucket_next;
    }
    size_t eb = fcache_entry_bytes(e);
    if (e->flags != 0) {
        size_t cur_meta = __atomic_load_n(&s->meta_bytes, __ATOMIC_RELAXED);
        __atomic_store_n(&s->meta_bytes, cur_meta >= eb ? cur_meta - eb : 0, __ATOMIC_RELAXED);
    } else {
        size_t cur_bytes = __atomic_load_n(&s->bytes, __ATOMIC_RELAXED);
        __atomic_store_n(&s->bytes, cur_bytes >= eb ? cur_bytes - eb : 0, __ATOMIC_RELAXED);
    }
    uint32_t cur_count = __atomic_load_n(&s->count, __ATOMIC_RELAXED);
    if (cur_count > 0) __atomic_store_n(&s->count, cur_count - 1u, __ATOMIC_RELAXED);
    e->evicted = true;
    // Drop the table's own reference (initialized to 1 on insert).
    if (__atomic_sub_fetch(&e->refs, 1u, __ATOMIC_ACQ_REL) == 0) fcache_entry_free(e);
}

static void fcache_release(FCacheEntry *e) {
    if (!e) return;
    if (__atomic_sub_fetch(&e->refs, 1u, __ATOMIC_ACQ_REL) == 0) fcache_entry_free(e);
}

static void fcache_invalidate_and_release(FCacheEntry *e) {
    if (!e) return;
    FCacheShard *s = &g_fcache[e->hash & (FCACHE_SHARDS - 1)];
    pthread_mutex_lock(&s->mu);
    if (!e->evicted) fcache_unlink_entry(s, e);
    pthread_mutex_unlock(&s->mu);
    fcache_release(e);
}

static bool fcache_try_admit(
    uint64_t h,
    const char *path,
    const struct stat *st,
    const uint8_t *data,
    size_t len,
    uint8_t flags,
    bool immediate
) {
    FCacheShard *s = &g_fcache[h & (FCACHE_SHARDS - 1)];
    size_t path_len = strlen(path);
    bool is_meta = (flags != 0);
    size_t est_bytes = sizeof(FCacheEntry) + (is_meta ? 0 : len) + path_len + 1;
    size_t max_budget = is_meta ? FCACHE_SHARD_META_MAX_BYTES : FCACHE_SHARD_MAX_BYTES;
    size_t *budget_ptr = is_meta ? &s->meta_bytes : &s->bytes;
    if (__atomic_load_n(budget_ptr, __ATOMIC_RELAXED) + est_bytes > max_budget) {
        return false;
    }

    size_t slot = (size_t)((h >> 16) & (FCACHE_SEEN_SLOTS - 1));
    pthread_mutex_lock(&s->mu);
    if (!immediate && __atomic_load_n(&s->seen[slot], __ATOMIC_RELAXED) != h) {
        __atomic_store_n(&s->seen[slot], h, __ATOMIC_RELAXED);
        pthread_mutex_unlock(&s->mu);
        return false;
    }
    if (__atomic_load_n(budget_ptr, __ATOMIC_RELAXED) + est_bytes > max_budget) {
        pthread_mutex_unlock(&s->mu);
        return false;
    }
    size_t b = (size_t)((h >> 4) & (FCACHE_BUCKETS - 1));
    for (FCacheEntry *cur = s->buckets[b]; cur; cur = cur->bucket_next) {
        if (cur->hash == h && strcmp(cur->path, path) == 0) {
            pthread_mutex_unlock(&s->mu);
            return false;
        }
    }
    pthread_mutex_unlock(&s->mu);

    FCacheEntry *e = (FCacheEntry *)calloc(1, sizeof(FCacheEntry));
    if (!e) return false;
    e->path = (char *)malloc(path_len + 1);
    if (!e->path) {
        free(e);
        return false;
    }
    memcpy(e->path, path, path_len + 1);
    if (len > 0 && !is_meta) {
        e->data = (uint8_t *)malloc(len);
        if (!e->data) {
            free(e->path);
            free(e);
            return false;
        }
        memcpy(e->data, data, len);
        e->len = len;
    }
    e->hash = h;
    e->dev = st->st_dev;
    e->ino = st->st_ino;
    e->file_size = st->st_size;
    e->mtime_sec = st->st_mtimespec.tv_sec;
    e->mtime_nsec = st->st_mtimespec.tv_nsec;
    e->ctime_sec = st->st_ctimespec.tv_sec;
    e->ctime_nsec = st->st_ctimespec.tv_nsec;
    e->flags = flags;
    e->refs = 1u; // Table reference.

    pthread_mutex_lock(&s->mu);
    size_t cur_bytes = __atomic_load_n(budget_ptr, __ATOMIC_RELAXED);
    if (cur_bytes + est_bytes > max_budget) {
        pthread_mutex_unlock(&s->mu);
        fcache_entry_free(e);
        return false;
    }
    for (FCacheEntry *cur = s->buckets[b]; cur; cur = cur->bucket_next) {
        if (cur->hash == h && strcmp(cur->path, path) == 0) {
            pthread_mutex_unlock(&s->mu);
            fcache_entry_free(e);
            return false;
        }
    }
    e->bucket_next = s->buckets[b];
    s->buckets[b] = e;
    __atomic_store_n(budget_ptr, cur_bytes + est_bytes, __ATOMIC_RELAXED);
    __atomic_store_n(&s->count, __atomic_load_n(&s->count, __ATOMIC_RELAXED) + 1u, __ATOMIC_RELAXED);
    pthread_mutex_unlock(&s->mu);
    return true;
}

static size_t fcache_total_entries(void) {
    size_t total = 0;
    for (size_t i = 0; i < FCACHE_SHARDS; i++) {
        total += (size_t)__atomic_load_n(&g_fcache[i].count, __ATOMIC_RELAXED);
    }
    return total;
}

static inline size_t max_scan_threads(void) {
    size_t t = max_pool_threads();
    // Cold XNU open()/close() contends past 3 threads; warm fcache hits do stat() + NEON SIMD and scale cleanly to 4 P-cores.
    size_t cap = fcache_total_entries() >= 256 ? 4 : 3;
    if (t > cap) t = cap;
    return t;
}

static void fcache_clear_all(void) {
    bool freed_any = false;
    for (size_t i = 0; i < FCACHE_SHARDS; i++) {
        FCacheShard *s = &g_fcache[i];
        pthread_mutex_lock(&s->mu);
        for (size_t b = 0; b < FCACHE_BUCKETS; b++) {
            while (s->buckets[b]) {
                freed_any = true;
                fcache_unlink_entry(s, s->buckets[b]);
            }
        }
        for (size_t slot = 0; slot < FCACHE_SEEN_SLOTS; slot++) {
            __atomic_store_n(&s->seen[slot], 0u, __ATOMIC_RELAXED);
        }
        pthread_mutex_unlock(&s->mu);
    }
    if (freed_any) malloc_zone_pressure_relief(NULL, 0);
}

static ReadScanStatus read_file_for_scan(
    const char *path,
    size_t whole_file_bytes,
    time_t now_sec,
    uint8_t **buf_ptr,
    size_t *cap_ptr,
    uint32_t *noatime_eperms,
    const uint8_t **out_data,
    size_t *out_len,
    bool *out_known_no_nul,
    FCacheEntry **out_cache_entry
) {
    *out_data = NULL;
    *out_len = 0;
    *out_known_no_nul = false;
    *out_cache_entry = NULL;

    uint64_t h = fcache_hash_path(path);
    FCacheShard *s = &g_fcache[h & (FCACHE_SHARDS - 1)];
    if (__atomic_load_n(&s->count, __ATOMIC_RELAXED) > 0) {
        size_t b = (size_t)((h >> 4) & (FCACHE_BUCKETS - 1));
        FCacheEntry *hit = NULL;
        pthread_mutex_lock(&s->mu);
        for (FCacheEntry *e = s->buckets[b]; e; e = e->bucket_next) {
            if (e->hash == h && strcmp(e->path, path) == 0) {
                __atomic_fetch_add(&e->refs, 1u, __ATOMIC_RELAXED);
                hit = e;
                break;
            }
        }
        pthread_mutex_unlock(&s->mu);
        if (hit) {
            struct stat st;
            if (stat(path, &st) != 0) {
                fcache_invalidate_and_release(hit);
                return READ_SCAN_EMPTY;
            }
            if (S_ISREG(st.st_mode) &&
                hit->dev == st.st_dev &&
                hit->ino == st.st_ino &&
                hit->file_size == st.st_size &&
                hit->mtime_sec == st.st_mtimespec.tv_sec &&
                hit->mtime_nsec == st.st_mtimespec.tv_nsec &&
                hit->ctime_sec == st.st_ctimespec.tv_sec &&
                hit->ctime_nsec == st.st_ctimespec.tv_nsec) {
                if (hit->flags & FCACHE_FLAG_HAS_NUL) {
                    fcache_release(hit);
                    return READ_SCAN_EMPTY;
                }
                if ((size_t)st.st_size > whole_file_bytes || (hit->flags & FCACHE_FLAG_UTF16)) {
                    fcache_release(hit);
                    return READ_SCAN_FALLBACK;
                }
                if (hit->len == 0) {
                    fcache_release(hit);
                    return READ_SCAN_EMPTY;
                }
                *out_data = hit->data;
                *out_len = hit->len;
                *out_known_no_nul = true;
                *out_cache_entry = hit;
                return READ_SCAN_OK;
            }
            fcache_invalidate_and_release(hit);
        }
    }

    int fd = open_readonly_noatime(path, O_NONBLOCK, noatime_eperms);
    if (fd < 0) return READ_SCAN_EMPTY;
    struct stat st;
    if (fstat(fd, &st) != 0) {
        close(fd);
        return READ_SCAN_EMPTY;
    }
    if (!S_ISREG(st.st_mode) || st.st_size <= 0) {
        close(fd);
        return READ_SCAN_EMPTY;
    }
    bool can_cache_meta =
        (st.st_mtimespec.tv_sec < now_sec - 2) &&
        (st.st_ctimespec.tv_sec < now_sec - 2);
    if ((size_t)st.st_size > whole_file_bytes) {
        // Peek first 8 KB before falling back to JS streaming so multi-MB binaries (archives, sqlite, images)
        // are rejected in C and cached as HAS_NUL with ~160 bytes of metadata.
        uint8_t peek[8192];
        ssize_t pn;
        do {
            pn = read(fd, peek, sizeof(peek));
        } while (pn < 0 && errno == EINTR);
        close(fd);
        if (pn >= 2 && ((peek[0] == 0xFF && peek[1] == 0xFE) || (peek[0] == 0xFE && peek[1] == 0xFF))) {
            if (can_cache_meta) fcache_try_admit(h, path, &st, NULL, 0, FCACHE_FLAG_UTF16, true);
            return READ_SCAN_FALLBACK;
        }
        if (pn > 0 && memchr(peek, 0, (size_t)pn) != NULL) {
            if (can_cache_meta) fcache_try_admit(h, path, &st, NULL, 0, FCACHE_FLAG_HAS_NUL, true);
            return READ_SCAN_EMPTY;
        }
        return READ_SCAN_FALLBACK;
    }
    size_t want_cap = (size_t)st.st_size;
    if (want_cap < FILTER_INITIAL_READ) want_cap = FILTER_INITIAL_READ;
    if (want_cap > whole_file_bytes) want_cap = whole_file_bytes;
    if (*cap_ptr < want_cap) {
        size_t next_cap = *cap_ptr ? *cap_ptr : FILTER_INITIAL_READ;
        while (next_cap < want_cap) next_cap *= 2;
        if (next_cap > whole_file_bytes) next_cap = whole_file_bytes;
        uint8_t *grown = (uint8_t *)realloc(*buf_ptr, next_cap);
        if (!grown) {
            close(fd);
            return READ_SCAN_FALLBACK;
        }
        *buf_ptr = grown;
        *cap_ptr = next_cap;
    }
    uint8_t *buf = *buf_ptr;
    size_t total = 0;
    size_t size = (size_t)st.st_size;
    size_t nul_checked_prefix = 0;
    if (size > FILTER_INITIAL_READ) {
        // Read the first 64 KB first so large binary files reject and cache HAS_NUL without reading the tail.
        while (total < FILTER_INITIAL_READ) {
            ssize_t n = read(fd, buf + total, FILTER_INITIAL_READ - total);
            if (n < 0) {
                if (errno == EINTR) continue;
                close(fd);
                return READ_SCAN_EMPTY;
            }
            if (n == 0) break;
            total += (size_t)n;
        }
        if (total >= 2 && ((buf[0] == 0xFF && buf[1] == 0xFE) || (buf[0] == 0xFE && buf[1] == 0xFF))) {
            close(fd);
            if (can_cache_meta) fcache_try_admit(h, path, &st, NULL, 0, FCACHE_FLAG_UTF16, true);
            return READ_SCAN_FALLBACK;
        }
        if (total > 0 && memchr(buf, 0, total) != NULL) {
            close(fd);
            if (can_cache_meta) fcache_try_admit(h, path, &st, NULL, 0, FCACHE_FLAG_HAS_NUL, true);
            return READ_SCAN_EMPTY;
        }
        nul_checked_prefix = total;
    }
    while (total < size) {
        ssize_t n = read(fd, buf + total, size - total);
        if (n < 0) {
            if (errno == EINTR) continue;
            close(fd);
            return READ_SCAN_EMPTY;
        }
        if (n == 0) break;
        total += (size_t)n;
    }
    close(fd);
    if (total == 0) return READ_SCAN_EMPTY;

    bool can_cache_body = can_cache_meta &&
        total == (size_t)st.st_size &&
        (size_t)st.st_size <= FCACHE_MAX_FILE_BYTES;

    const uint8_t *data = buf;
    size_t len = total;
    size_t bom_len = 0;
    if (len >= 3 && buf[0] == 0xEF && buf[1] == 0xBB && buf[2] == 0xBF) {
        bom_len = 3;
        data = buf + 3;
        len = total - 3;
    } else if (len >= 2 && ((buf[0] == 0xFF && buf[1] == 0xFE) || (buf[0] == 0xFE && buf[1] == 0xFF))) {
        if (can_cache_meta) fcache_try_admit(h, path, &st, NULL, 0, FCACHE_FLAG_UTF16, (size_t)st.st_size > 65536);
        return READ_SCAN_FALLBACK;
    }
    if (len == 0) return READ_SCAN_EMPTY;
    size_t nul_scan_off = nul_checked_prefix > bom_len ? (nul_checked_prefix - bom_len) : 0;
    if (nul_scan_off > len) nul_scan_off = len;

    if (can_cache_body && __atomic_load_n(&s->bytes, __ATOMIC_RELAXED) + sizeof(FCacheEntry) + len <= FCACHE_SHARD_MAX_BYTES) {
        size_t slot = (size_t)((h >> 16) & (FCACHE_SEEN_SLOTS - 1));
        if (__atomic_load_n(&s->seen[slot], __ATOMIC_RELAXED) != h) {
            // Strike 1: record in lock-free seen table and skip eager full-file memchr(0) + shard lock
            // so cold single-pass searches avoid scanning non-matching files twice.
            __atomic_store_n(&s->seen[slot], h, __ATOMIC_RELAXED);
        } else {
            if (nul_scan_off < len && memchr(data + nul_scan_off, 0, len - nul_scan_off) != NULL) {
                fcache_try_admit(h, path, &st, NULL, 0, FCACHE_FLAG_HAS_NUL, (size_t)st.st_size > 65536);
                return READ_SCAN_EMPTY;
            }
            fcache_try_admit(h, path, &st, data, len, 0, false);
            *out_known_no_nul = true;
        }
    } else if (can_cache_meta && (size_t)st.st_size > FCACHE_MAX_FILE_BYTES) {
        if (nul_scan_off < len && memchr(data + nul_scan_off, 0, len - nul_scan_off) != NULL) {
            fcache_try_admit(h, path, &st, NULL, 0, FCACHE_FLAG_HAS_NUL, true);
            return READ_SCAN_EMPTY;
        }
        *out_known_no_nul = true;
    }
    *out_data = data;
    *out_len = len;
    return READ_SCAN_OK;
}
#else
typedef struct FCacheEntry FCacheEntry;
static inline void fcache_release(FCacheEntry *e) { (void)e; }
static inline void fcache_clear_all(void) {}
static inline size_t max_scan_threads(void) { return max_file_io_threads(); }

static ReadScanStatus read_file_for_scan(
    const char *path,
    size_t whole_file_bytes,
    time_t now_sec,
    uint8_t **buf_ptr,
    size_t *cap_ptr,
    uint32_t *noatime_eperms,
    const uint8_t **out_data,
    size_t *out_len,
    bool *out_known_no_nul,
    FCacheEntry **out_cache_entry
) {
    (void)now_sec;
    *out_data = NULL;
    *out_len = 0;
    *out_known_no_nul = false;
    *out_cache_entry = NULL;

    int fd = open_readonly_noatime(path, O_NONBLOCK, noatime_eperms);
    if (fd < 0) return READ_SCAN_EMPTY;
    if (*cap_ptr < FILTER_INITIAL_READ) {
        size_t next_cap = FILTER_INITIAL_READ;
        uint8_t *grown = (uint8_t *)realloc(*buf_ptr, next_cap);
        if (!grown) {
            close(fd);
            return READ_SCAN_FALLBACK;
        }
        *buf_ptr = grown;
        *cap_ptr = next_cap;
    }
    uint8_t *buf = *buf_ptr;
    size_t total = 0;
    size_t init_cap = whole_file_bytes < FILTER_INITIAL_READ ? whole_file_bytes : FILTER_INITIAL_READ;
    while (total < init_cap) {
        ssize_t n = read(fd, buf + total, init_cap - total);
        if (n < 0) {
            if (errno == EINTR) continue;
            if (total == 0) {
                close(fd);
                return READ_SCAN_EMPTY;
            }
            break;
        }
        if (n == 0) break;
        total += (size_t)n;
    }
    if (total == 0) {
        close(fd);
        return READ_SCAN_EMPTY;
    }
    if (total == init_cap) {
        struct stat st;
        if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size <= 0) {
            close(fd);
            return READ_SCAN_EMPTY;
        }
        size_t size = (size_t)st.st_size;
        bool is_utf16_bom = total >= 2 && ((buf[0] == 0xFF && buf[1] == 0xFE) || (buf[0] == 0xFE && buf[1] == 0xFF));
        if (is_utf16_bom) {
            close(fd);
            return READ_SCAN_FALLBACK;
        }
        if (memchr(buf, 0, total) != NULL) {
            close(fd);
            return READ_SCAN_EMPTY;
        }
        if (size > whole_file_bytes) {
            close(fd);
            return READ_SCAN_FALLBACK;
        }
        if (size > total) {
            if (*cap_ptr < size) {
                size_t next_cap = *cap_ptr;
                while (next_cap < size) next_cap *= 2;
                if (next_cap > whole_file_bytes) next_cap = whole_file_bytes;
                uint8_t *grown = (uint8_t *)realloc(*buf_ptr, next_cap);
                if (!grown) {
                    close(fd);
                    return READ_SCAN_FALLBACK;
                }
                *buf_ptr = grown;
                *cap_ptr = next_cap;
                buf = grown;
            }
            while (total < size) {
                ssize_t n = read(fd, buf + total, size - total);
                if (n < 0) {
                    if (errno == EINTR) continue;
                    close(fd);
                    return READ_SCAN_EMPTY;
                }
                if (n == 0) break;
                total += (size_t)n;
            }
        }
    }
    close(fd);
    if (total == 0) return READ_SCAN_EMPTY;

    const uint8_t *data = buf;
    size_t len = total;
    if (len >= 3 && buf[0] == 0xEF && buf[1] == 0xBB && buf[2] == 0xBF) {
        data = buf + 3;
        len = total - 3;
    } else if (len >= 2 && ((buf[0] == 0xFF && buf[1] == 0xFE) || (buf[0] == 0xFE && buf[1] == 0xFF))) {
        return READ_SCAN_FALLBACK;
    }
    if (len == 0) return READ_SCAN_EMPTY;
    *out_data = data;
    *out_len = len;
    return READ_SCAN_OK;
}
#endif

static uint8_t check_one_file(const FilterContext *ctx, const char *path, uint8_t **buf_ptr, size_t *cap_ptr, uint32_t *noatime_eperms) {
    const uint8_t *data = NULL;
    size_t len = 0;
    bool known_no_nul = false;
    FCacheEntry *cache_entry = NULL;
    ReadScanStatus st = read_file_for_scan(
        path,
        ctx->whole_file_bytes,
        ctx->now_sec,
        buf_ptr,
        cap_ptr,
        noatime_eperms,
        &data,
        &len,
        &known_no_nul,
        &cache_entry
    );
    if (st == READ_SCAN_EMPTY) return 0;
    if (st == READ_SCAN_FALLBACK) return 1;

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
            if (contains_exact(data, len, &ctx->needles[k])) {
                found = true;
                break;
            }
        }
    }
    uint8_t ret = (found && (known_no_nul || memchr(data, 0, len) == NULL)) ? 1 : 0;
    fcache_release(cache_entry);
    return ret;
}

static void filter_worker_task(void *arg, size_t worker_id) {
    FilterContext *ctx = (FilterContext *)arg;
    bool use_pool_buf = worker_id < FILTER_MAX_THREADS;
    uint8_t *buf = use_pool_buf ? g_pool.filter_bufs[worker_id] : NULL;
    size_t cap = use_pool_buf ? g_pool.filter_caps[worker_id] : 0;
    if (!buf) {
        cap = 65536;
        buf = (uint8_t *)malloc(cap);
        if (!buf) cap = 0;
    }
    size_t batch = ctx->batch_size > 0 ? ctx->batch_size : FILTER_BATCH_FILES;
    uint32_t noatime_eperms = 0;
    for (;;) {
        if (ctx->enough > 0 && __atomic_load_n(&ctx->found, __ATOMIC_RELAXED) >= ctx->enough) break;
        size_t start = __atomic_fetch_add(&ctx->next_idx, batch, __ATOMIC_RELAXED);
        if (start >= ctx->num_files) break;
        size_t end = start + batch;
        if (end > ctx->num_files) end = ctx->num_files;
        size_t found = 0;
        for (size_t i = start; i < end; i++) {
            const char *path = ctx->path_arena + ctx->path_offsets[i];
            ctx->flags[i] = check_one_file(ctx, path, &buf, &cap, &noatime_eperms);
            found += ctx->flags[i];
        }
        if (ctx->enough > 0 && found > 0) __atomic_fetch_add(&ctx->found, found, __ATOMIC_RELAXED);
    }
    if (!use_pool_buf) {
        free(buf);
        return;
    }
    if (cap > FILTER_SCRATCH_MAX_KEEP) {
        free(buf);
        buf = NULL;
        cap = 0;
    }
    g_pool.filter_bufs[worker_id] = buf;
    g_pool.filter_caps[worker_id] = cap;
}

static inline size_t clamp_whole_file_bytes(double v) {
    if (!isfinite(v) || v < 1.0) return 2 * 1024 * 1024;
    if (v > (double)(256 * 1024 * 1024)) return 256 * 1024 * 1024;
    return (size_t)v;
}

static napi_value filter_files(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4];
    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 4) {
        napi_throw_type_error(env, NULL, "filterFiles expects (paths, needles, ignoreCase, wholeFileBytes)");
        return NULL;
    }
    bool is_needles_arr = false;
    if (napi_is_array(env, argv[1], &is_needles_arr) != napi_ok || !is_needles_arr) {
        napi_throw_type_error(env, NULL, "needles must be an array");
        return NULL;
    }
    bool ignore_case = false;
    double whole_file_d = 0;
    if (napi_get_value_bool(env, argv[2], &ignore_case) != napi_ok ||
        napi_get_value_double(env, argv[3], &whole_file_d) != napi_ok) {
        napi_throw_type_error(env, NULL, "invalid ignoreCase or wholeFileBytes");
        return NULL;
    }
    size_t whole_file_bytes = clamp_whole_file_bytes(whole_file_d);

    uint32_t num_needles = 0;
    if (napi_get_array_length(env, argv[1], &num_needles) != napi_ok) {
        return NULL;
    }
    if (num_needles == 0 || num_needles > MAX_FILTER_NEEDLES) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        return null_val;
    }

    PathInput paths;
    if (!extract_paths(env, argv[0], false, &paths)) {
        path_input_free(&paths);
        napi_value null_val;
        napi_get_null(env, &null_val);
        return null_val;
    }
    size_t num_files = paths.count;

    napi_value ab = NULL, result = NULL;
    void *flags_data = NULL;
    if (napi_create_arraybuffer(env, num_files, &flags_data, &ab) != napi_ok ||
        napi_create_typedarray(env, napi_uint8_array, num_files, ab, 0, &result) != napi_ok) {
        path_input_free(&paths);
        return NULL;
    }
    if (num_files == 0) {
        path_input_free(&paths);
        return result;
    }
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
            type != napi_uint8_array ||
            !prepare_filter_needle((const uint8_t *)ndata, nlen, ignore_case, &needles[k])) {
            ok = false;
            break;
        }
    }

    if (ok) {
        size_t max_t = max_scan_threads();
        size_t nthreads = num_files < 64 ? 1 : (num_files / 64);
        if (nthreads < 1) nthreads = 1;
        if (nthreads > max_t) nthreads = max_t;
        FilterContext ctx = {
            .path_arena = paths.arena,
            .path_offsets = paths.offsets,
            .num_files = num_files,
            .needles = needles,
            .num_needles = num_needles,
            .ignore_case = ignore_case,
            .whole_file_bytes = whole_file_bytes,
            .flags = (uint8_t *)flags_data,
            .batch_size = dynamic_batch_size(num_files, nthreads),
            .now_sec = time(NULL),
            .next_idx = 0,
        };
        pool_run(filter_worker_task, &ctx, nthreads);
    }

    path_input_free(&paths);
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
    _Alignas(64) size_t next_idx;
    _Alignas(64) int failed;
} StampContext;

static inline double timespec_to_ms(time_t sec, long nsec) {
    return (double)sec * 1000.0 + (double)nsec / 1e6;
}

#if defined(__linux__) && defined(SYS_statx) && defined(STATX_TYPE) && defined(AT_STATX_DONT_SYNC)
static int g_statx_unsupported = 0;

static inline double timespec_to_ms_i64(int64_t sec, uint32_t nsec) {
    return (double)sec * 1000.0 + (double)nsec / 1e6;
}
#endif

static void stamp_worker_task(void *arg, size_t worker_id) {
    (void)worker_id;
    StampContext *ctx = (StampContext *)arg;
    for (;;) {
        if (__atomic_load_n(&ctx->failed, __ATOMIC_RELAXED)) break;
        size_t start = __atomic_fetch_add(&ctx->next_idx, 16, __ATOMIC_RELAXED);
        if (start >= ctx->num_folders) break;
        size_t end = start + 16;
        if (end > ctx->num_folders) end = ctx->num_folders;
        for (size_t k = start; k < end; k++) {
            if (__atomic_load_n(&ctx->failed, __ATOMIC_RELAXED)) return;
            const char *path = ctx->path_arena + ctx->path_offsets[k];
            double mtime_ms = 0.0;
            double ctime_ms = 0.0;
            double size = 0.0;
            double ino = 0.0;
            bool stat_ok = false;
#if defined(__linux__) && defined(SYS_statx) && defined(STATX_TYPE) && defined(AT_STATX_DONT_SYNC)
            if (!__atomic_load_n(&g_statx_unsupported, __ATOMIC_RELAXED)) {
                const unsigned int req_mask = STATX_TYPE | STATX_INO | STATX_SIZE | STATX_MTIME | STATX_CTIME;
                struct statx stx;
                memset(&stx, 0, sizeof(stx));
                long rc = syscall(
                    SYS_statx,
                    AT_FDCWD,
                    path,
                    AT_STATX_DONT_SYNC,
                    req_mask,
                    &stx
                );
                if (rc == 0) {
                    if ((stx.stx_mask & req_mask) == req_mask) {
                        if (!S_ISDIR(stx.stx_mode)) {
                            __atomic_store_n(&ctx->failed, 1, __ATOMIC_RELAXED);
                            return;
                        }
                        mtime_ms = timespec_to_ms_i64(stx.stx_mtime.tv_sec, stx.stx_mtime.tv_nsec);
                        ctime_ms = timespec_to_ms_i64(stx.stx_ctime.tv_sec, stx.stx_ctime.tv_nsec);
                        size = (double)stx.stx_size;
                        ino = (double)stx.stx_ino;
                        stat_ok = true;
                    }
                } else if (errno == ENOSYS || errno == EPERM) {
                    __atomic_store_n(&g_statx_unsupported, 1, __ATOMIC_RELAXED);
                } else {
                    __atomic_store_n(&ctx->failed, 1, __ATOMIC_RELAXED);
                    return;
                }
            }
#endif
            if (!stat_ok) {
                struct stat st;
                if (stat(path, &st) != 0 || !S_ISDIR(st.st_mode)) {
                    __atomic_store_n(&ctx->failed, 1, __ATOMIC_RELAXED);
                    return;
                }
#ifdef __APPLE__
                mtime_ms = timespec_to_ms(st.st_mtimespec.tv_sec, st.st_mtimespec.tv_nsec);
                ctime_ms = timespec_to_ms(st.st_ctimespec.tv_sec, st.st_ctimespec.tv_nsec);
#else
                mtime_ms = timespec_to_ms(st.st_mtim.tv_sec, st.st_mtim.tv_nsec);
                ctime_ms = timespec_to_ms(st.st_ctim.tv_sec, st.st_ctim.tv_nsec);
#endif
                size = (double)st.st_size;
                ino = (double)st.st_ino;
            }
            size_t at = 4 * k;
            if (ctx->first) {
                if (!(mtime_ms < ctx->changed_before && ctime_ms < ctx->changed_before)) {
                    __atomic_store_n(&ctx->failed, 1, __ATOMIC_RELAXED);
                    return;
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
                return;
            }
        }
    }
}

static napi_value check_folder_stamps(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4];
    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 4) {
        napi_throw_type_error(env, NULL, "checkFolderStamps expects (folders, stamps, first, changedBefore)");
        return NULL;
    }
    PathInput folders;
    if (!extract_paths(env, argv[0], false, &folders)) {
        path_input_free(&folders);
        return NULL;
    }
    size_t num_folders = folders.count;
    napi_typedarray_type ta_type;
    size_t ta_len = 0;
    void *ta_data = NULL;
    if (napi_get_typedarray_info(env, argv[1], &ta_type, &ta_len, &ta_data, NULL, NULL) != napi_ok ||
        ta_type != napi_float64_array || ta_len < num_folders * 4) {
        path_input_free(&folders);
        napi_throw_type_error(env, NULL, "stamps must be a Float64Array of length >= 4 * folders.length");
        return NULL;
    }
    bool first = false;
    double changed_before = 0;
    if (napi_get_value_bool(env, argv[2], &first) != napi_ok ||
        napi_get_value_double(env, argv[3], &changed_before) != napi_ok) {
        path_input_free(&folders);
        return NULL;
    }
    if (num_folders == 0) {
        path_input_free(&folders);
        napi_value res;
        napi_get_boolean(env, true, &res);
        return res;
    }

    StampContext ctx = {
        .path_arena = folders.arena,
        .path_offsets = folders.offsets,
        .num_folders = num_folders,
        .stamps = (double *)ta_data,
        .first = first,
        .changed_before = changed_before,
        .next_idx = 0,
        .failed = 0,
    };
    size_t max_t = max_stamp_threads(num_folders);
    size_t nthreads = num_folders < 64 ? 1 : (num_folders / 64);
    if (nthreads < 1) nthreads = 1;
    if (nthreads > max_t) nthreads = max_t;
    pool_run(stamp_worker_task, &ctx, nthreads);
    bool unchanged = ctx.failed == 0;

    path_input_free(&folders);
    napi_value res;
    napi_get_boolean(env, unchanged, &res);
    return res;
}

typedef struct {
    char *names_buf;      // Entries stored NUL-terminated back-to-back (names_len includes each trailing '\0').
    size_t names_len;
    size_t names_cap;
    uint8_t *kinds;
    size_t count;
    size_t cap;
    uint8_t dir_flags;    // bit 0 = .git, bit 1 = .gitignore, bit 2 = .ignore
} DirList;

typedef struct {
    const char *path_arena;
    const size_t *path_offsets;
    const size_t *path_lens;
    size_t num_dirs;
    DirList *lists;
    _Alignas(64) size_t next_idx;
} ReadDirsContext;

static void dir_list_free(DirList *list) {
    free(list->names_buf);
    free(list->kinds);
}

static inline bool dir_list_push(DirList *out, const char *name, size_t nlen, uint8_t kind) {
    if (name[0] == '.') {
        if (nlen == 4 && memcmp(name, ".git", 4) == 0) out->dir_flags |= 1u;
        else if (nlen == 10 && memcmp(name, ".gitignore", 10) == 0) out->dir_flags |= 2u;
        else if (nlen == 7 && memcmp(name, ".ignore", 7) == 0) out->dir_flags |= 4u;
    }
    if (out->count == out->cap) {
        size_t next_cap = out->cap ? out->cap * 2 : 32;
        uint8_t *nk = (uint8_t *)realloc(out->kinds, next_cap * sizeof(uint8_t));
        if (!nk) return false;
        out->kinds = nk;
        out->cap = next_cap;
    }
    size_t need = out->names_len + nlen + 1;
    if (need > out->names_cap) {
        size_t next_cap = out->names_cap ? out->names_cap * 2 : 1024;
        while (next_cap < need) next_cap *= 2;
        char *nb = (char *)realloc(out->names_buf, next_cap);
        if (!nb) return false;
        out->names_buf = nb;
        out->names_cap = next_cap;
    }
    out->kinds[out->count] = kind;
    memcpy(out->names_buf + out->names_len, name, nlen);
    out->names_buf[out->names_len + nlen] = '\0';
    out->names_len += nlen + 1;
    out->count++;
    return true;
}

#ifdef __linux__
typedef struct {
    uint64_t d_ino;
    int64_t d_off;
    uint16_t d_reclen;
    uint8_t d_type;
    char d_name[];
} LinuxDirent64;

static void read_one_dir(const char *dir_path, size_t dir_len, DirList *out, uint8_t *scratch, size_t scratch_cap, uint32_t *noatime_eperms) {
    (void)dir_len;
    int fd = open_readonly_noatime(dir_path, O_DIRECTORY, noatime_eperms);
    if (fd < 0) return;
    for (;;) {
        long nread = syscall(SYS_getdents64, fd, scratch, scratch_cap);
        if (nread < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (nread == 0) break;
        long pos = 0;
        while (pos < nread) {
            const LinuxDirent64 *de = (const LinuxDirent64 *)(scratch + pos);
            pos += de->d_reclen;
            const char *name = de->d_name;
            if (name[0] == '.' && (name[1] == '\0' || (name[1] == '.' && name[2] == '\0'))) continue;
            uint8_t kind = 3;
            switch (de->d_type) {
                case DT_REG: kind = 0; break;
                case DT_DIR: kind = 1; break;
                case DT_LNK: kind = 2; break;
                case DT_UNKNOWN: {
                    struct stat st;
                    if (fstatat(fd, name, &st, AT_SYMLINK_NOFOLLOW) == 0) {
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
            if (!dir_list_push(out, name, strlen(name), kind)) {
                close(fd);
                return;
            }
        }
    }
    close(fd);
}
#else
static void read_one_dir(const char *dir_path, size_t dir_len, DirList *out, uint8_t *scratch, size_t scratch_cap, uint32_t *noatime_eperms) {
    (void)scratch;
    (void)scratch_cap;
    (void)noatime_eperms;
    DIR *dp = opendir(dir_path);
    if (!dp) return;
    int dir_fd = dirfd(dp);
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
                struct stat st;
                bool st_ok = false;
                if (dir_fd >= 0 && fstatat(dir_fd, name, &st, AT_SYMLINK_NOFOLLOW) == 0) {
                    st_ok = true;
                } else {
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
                    st_ok = lstat(full_path, &st) == 0;
                }
                if (st_ok) {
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
        if (!dir_list_push(out, name, strlen(name), kind)) break;
    }
    free(full_path);
    closedir(dp);
}
#endif

static void read_dirs_worker_task(void *arg, size_t worker_id) {
    ReadDirsContext *ctx = (ReadDirsContext *)arg;
    uint32_t noatime_eperms = 0;
#ifdef __linux__
    bool use_pool_buf = worker_id < FILTER_MAX_THREADS;
    uint8_t *scratch = use_pool_buf ? g_pool.dir_bufs[worker_id] : NULL;
    if (!scratch) {
        scratch = (uint8_t *)malloc(DIR_GETDENTS_BUF_BYTES);
        if (!scratch) return;
    }
    for (;;) {
        size_t start = __atomic_fetch_add(&ctx->next_idx, 4, __ATOMIC_RELAXED);
        if (start >= ctx->num_dirs) break;
        size_t end = start + 4;
        if (end > ctx->num_dirs) end = ctx->num_dirs;
        for (size_t idx = start; idx < end; idx++) {
            read_one_dir(ctx->path_arena + ctx->path_offsets[idx], ctx->path_lens[idx], &ctx->lists[idx], scratch, DIR_GETDENTS_BUF_BYTES, &noatime_eperms);
        }
    }
    if (use_pool_buf) g_pool.dir_bufs[worker_id] = scratch;
    else free(scratch);
#else
    (void)worker_id;
    for (;;) {
        size_t start = __atomic_fetch_add(&ctx->next_idx, 4, __ATOMIC_RELAXED);
        if (start >= ctx->num_dirs) break;
        size_t end = start + 4;
        if (end > ctx->num_dirs) end = ctx->num_dirs;
        for (size_t idx = start; idx < end; idx++) {
            read_one_dir(ctx->path_arena + ctx->path_offsets[idx], ctx->path_lens[idx], &ctx->lists[idx], NULL, 0, &noatime_eperms);
        }
    }
#endif
}

static napi_value read_dirs_batch_impl(napi_env env, napi_callback_info info, bool packed) {
    size_t argc = 1;
    napi_value arg;
    if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) != napi_ok || argc < 1) {
        napi_throw_type_error(env, NULL, "readDirsBatch expects (dirs)");
        return NULL;
    }
    PathInput dirs;
    if (!extract_paths(env, arg, true, &dirs)) {
        path_input_free(&dirs);
        return NULL;
    }
    size_t num_dirs = dirs.count;
    DirList *lists = num_dirs ? (DirList *)calloc(num_dirs, sizeof(DirList)) : NULL;
    bool ok = (num_dirs == 0 || lists != NULL);

    napi_value result = NULL;
    if (ok) {
        if (num_dirs > 0) {
            ReadDirsContext ctx = {
                .path_arena = dirs.arena,
                .path_offsets = dirs.offsets,
                .path_lens = dirs.lens,
                .num_dirs = num_dirs,
                .lists = lists,
                .next_idx = 0,
            };
            size_t max_t = max_dir_threads();
            size_t nthreads = num_dirs < 8 ? 1 : (num_dirs / 8);
            if (nthreads < 1) nthreads = 1;
            if (nthreads > max_t) nthreads = max_t;
            pool_run(read_dirs_worker_task, &ctx, nthreads);
        }

        size_t total_entries = 0;
        size_t total_name_bytes = 0;
        for (size_t d = 0; d < num_dirs; d++) {
            total_entries += lists[d].count;
            total_name_bytes += lists[d].names_len;
        }

        napi_value kinds_ab = NULL, kinds_ta = NULL, offsets_ab = NULL, offsets_ta = NULL;
        void *kinds_data = NULL, *offsets_data = NULL;
        if (napi_create_object(env, &result) == napi_ok &&
            napi_create_arraybuffer(env, total_entries, &kinds_data, &kinds_ab) == napi_ok &&
            napi_create_typedarray(env, napi_uint8_array, total_entries, kinds_ab, 0, &kinds_ta) == napi_ok &&
            napi_create_arraybuffer(env, (num_dirs + 1) * sizeof(uint32_t), &offsets_data, &offsets_ab) == napi_ok &&
            napi_create_typedarray(env, napi_uint32_array, num_dirs + 1, offsets_ab, 0, &offsets_ta) == napi_ok) {
            uint8_t *kinds_out = (uint8_t *)kinds_data;
            uint32_t *offsets_out = (uint32_t *)offsets_data;
            if (packed) {
                // Each DirList already stores names NUL-terminated; omit the single final NUL for packed_bytes.
                size_t packed_bytes = total_name_bytes > 0 ? (total_name_bytes - 1) : 0;
                napi_value names_ab = NULL, names_ta = NULL, flags_ab = NULL, flags_ta = NULL;
                void *names_data = NULL, *flags_data = NULL;
                if (napi_create_arraybuffer(env, packed_bytes, &names_data, &names_ab) == napi_ok &&
                    napi_create_typedarray(env, napi_uint8_array, packed_bytes, names_ab, 0, &names_ta) == napi_ok &&
                    napi_create_arraybuffer(env, num_dirs, &flags_data, &flags_ab) == napi_ok &&
                    napi_create_typedarray(env, napi_uint8_array, num_dirs, flags_ab, 0, &flags_ta) == napi_ok) {
                    char *names_out = (char *)names_data;
                    uint8_t *flags_out = (uint8_t *)flags_data;
                    size_t npos = 0;
                    uint32_t cursor = 0;
                    for (size_t d = 0; d < num_dirs; d++) {
                        offsets_out[d] = cursor;
                        DirList *list = &lists[d];
                        flags_out[d] = list->dir_flags;
                        if (list->count > 0) {
                            size_t copy_len = list->names_len;
                            if (npos + copy_len > packed_bytes) copy_len = packed_bytes - npos;
                            if (copy_len > 0) memcpy(names_out + npos, list->names_buf, copy_len);
                            npos += list->names_len;
                            memcpy(kinds_out + cursor, list->kinds, list->count);
                            cursor += (uint32_t)list->count;
                        }
                    }
                    offsets_out[num_dirs] = cursor;
                    napi_set_named_property(env, result, "namesBuf", names_ta);
                    napi_set_named_property(env, result, "kinds", kinds_ta);
                    napi_set_named_property(env, result, "offsets", offsets_ta);
                    napi_set_named_property(env, result, "dirFlags", flags_ta);
                } else {
                    ok = false;
                }
            } else {
                napi_value names_arr = NULL;
                if (napi_create_array_with_length(env, total_entries, &names_arr) == napi_ok) {
                    uint32_t cursor = 0;
                    for (size_t d = 0; d < num_dirs; d++) {
                        offsets_out[d] = cursor;
                        DirList *list = &lists[d];
                        size_t npos = 0;
                        for (size_t j = 0; j < list->count; j++) {
                            const char *name = list->names_buf + npos;
                            size_t nlen = strlen(name);
                            npos += nlen + 1;
                            napi_value s;
                            if (napi_create_string_utf8(env, name, nlen, &s) != napi_ok ||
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
        } else {
            ok = false;
        }
    }

    if (lists) {
        for (size_t d = 0; d < num_dirs; d++) dir_list_free(&lists[d]);
        free(lists);
    }
    path_input_free(&dirs);

    if (!ok) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        return null_val;
    }
    return result;
}

static napi_value read_dirs_batch(napi_env env, napi_callback_info info) {
    return read_dirs_batch_impl(env, info, false);
}

static napi_value read_dirs_batch_packed(napi_env env, napi_callback_info info) {
    return read_dirs_batch_impl(env, info, true);
}

// --- Off-main-thread N-API async work variants (prevents main-thread stalls under concurrent subagents) ---

typedef struct {
    napi_async_work work;
    napi_deferred deferred;
    napi_ref paths_ref;
    PathInput paths;
    FilterNeedle needles[MAX_FILTER_NEEDLES];
    uint32_t num_needles;
    bool ignore_case;
    size_t whole_file_bytes;
    uint8_t *flags;
    size_t enough;
    size_t scanned; // the files taken, all before the others: the length of the result
} AsyncFilterWork;

static void async_filter_free(napi_env env, AsyncFilterWork *w) {
    if (!w) return;
    if (w->paths_ref) napi_delete_reference(env, w->paths_ref);
    if (w->work) napi_delete_async_work(env, w->work);
    path_input_free(&w->paths);
    for (uint32_t k = 0; k < w->num_needles; k++) free(w->needles[k].bytes);
    free(w->flags);
    free(w);
}

static void async_filter_execute(napi_env env, void *data) {
    (void)env;
    AsyncFilterWork *w = (AsyncFilterWork *)data;
    size_t max_t = max_scan_threads();
    size_t nthreads = w->paths.count < 64 ? 1 : (w->paths.count / 64);
    if (nthreads < 1) nthreads = 1;
    if (nthreads > max_t) nthreads = max_t;
    FilterContext ctx = {
        .path_arena = w->paths.arena,
        .path_offsets = w->paths.offsets,
        .num_files = w->paths.count,
        .needles = w->needles,
        .num_needles = w->num_needles,
        .ignore_case = w->ignore_case,
        .whole_file_bytes = w->whole_file_bytes,
        .flags = w->flags,
        .batch_size = dynamic_batch_size(w->paths.count, nthreads),
        .now_sec = time(NULL),
        .enough = w->enough,
        .next_idx = 0,
    };
    pool_run(filter_worker_task, &ctx, nthreads);
    w->scanned = ctx.next_idx < w->paths.count ? ctx.next_idx : w->paths.count;
}

static void async_filter_complete(napi_env env, napi_status status, void *data) {
    AsyncFilterWork *w = (AsyncFilterWork *)data;
    napi_value result = NULL;
    if (status == napi_ok) {
        napi_value ab = NULL;
        void *ab_data = NULL;
        if (napi_create_arraybuffer(env, w->scanned, &ab_data, &ab) == napi_ok &&
            napi_create_typedarray(env, napi_uint8_array, w->scanned, ab, 0, &result) == napi_ok) {
            if (w->scanned > 0 && ab_data && w->flags) {
                memcpy(ab_data, w->flags, w->scanned);
            }
        } else {
            napi_get_null(env, &result);
        }
    } else {
        napi_get_null(env, &result);
    }
    napi_resolve_deferred(env, w->deferred, result);
    async_filter_free(env, w);
}

static napi_value filter_files_async(napi_env env, napi_callback_info info) {
    size_t argc = 5;
    napi_value argv[5];
    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 4) {
        napi_throw_type_error(env, NULL, "filterFilesAsync expects (paths, needles, ignoreCase, wholeFileBytes, enough?)");
        return NULL;
    }
    bool is_needles_arr = false;
    if (napi_is_array(env, argv[1], &is_needles_arr) != napi_ok || !is_needles_arr) {
        napi_throw_type_error(env, NULL, "needles must be an array");
        return NULL;
    }
    bool ignore_case = false;
    double whole_file_d = 0;
    if (napi_get_value_bool(env, argv[2], &ignore_case) != napi_ok ||
        napi_get_value_double(env, argv[3], &whole_file_d) != napi_ok) {
        napi_throw_type_error(env, NULL, "invalid ignoreCase or wholeFileBytes");
        return NULL;
    }
    size_t whole_file_bytes = clamp_whole_file_bytes(whole_file_d);
    uint32_t enough = 0;
    if (argc < 5 || napi_get_value_uint32(env, argv[4], &enough) != napi_ok) enough = 0;

    napi_deferred deferred = NULL;
    napi_value promise = NULL;
    if (napi_create_promise(env, &deferred, &promise) != napi_ok) return NULL;

    uint32_t num_needles = 0;
    if (napi_get_array_length(env, argv[1], &num_needles) != napi_ok || num_needles == 0 || num_needles > MAX_FILTER_NEEDLES) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }

    AsyncFilterWork *w = (AsyncFilterWork *)calloc(1, sizeof(AsyncFilterWork));
    if (!w) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }
    w->deferred = deferred;
    w->ignore_case = ignore_case;
    w->whole_file_bytes = whole_file_bytes;
    w->num_needles = num_needles;
    w->enough = enough;

    if (!extract_paths(env, argv[0], false, &w->paths)) {
        async_filter_free(env, w);
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }
    if (w->paths.count == 0) {
        async_filter_free(env, w);
        napi_value ab = NULL, empty = NULL;
        void *ab_data = NULL;
        if (napi_create_arraybuffer(env, 0, &ab_data, &ab) == napi_ok &&
            napi_create_typedarray(env, napi_uint8_array, 0, ab, 0, &empty) == napi_ok) {
            napi_resolve_deferred(env, deferred, empty);
        } else {
            napi_value null_val;
            napi_get_null(env, &null_val);
            napi_resolve_deferred(env, deferred, null_val);
        }
        return promise;
    }
    // Pin TypedArray backing buffer when extract_paths references argv[0] without copying.
    if (!w->paths.owned_arena) {
        if (napi_create_reference(env, argv[0], 1, &w->paths_ref) != napi_ok) {
            async_filter_free(env, w);
            napi_value null_val;
            napi_get_null(env, &null_val);
            napi_resolve_deferred(env, deferred, null_val);
            return promise;
        }
    }

    bool ok = true;
    for (uint32_t k = 0; k < num_needles; k++) {
        napi_value item;
        napi_typedarray_type type;
        size_t nlen = 0;
        void *ndata = NULL;
        if (napi_get_element(env, argv[1], k, &item) != napi_ok ||
            napi_get_typedarray_info(env, item, &type, &nlen, &ndata, NULL, NULL) != napi_ok ||
            type != napi_uint8_array ||
            !prepare_filter_needle((const uint8_t *)ndata, nlen, ignore_case, &w->needles[k])) {
            ok = false;
            break;
        }
    }

    if (ok) {
        w->flags = (uint8_t *)calloc(w->paths.count, 1);
        if (!w->flags) ok = false;
    }

    napi_value resource_name = NULL;
    if (!ok ||
        napi_create_string_utf8(env, "pi_filter_files_async", NAPI_AUTO_LENGTH, &resource_name) != napi_ok ||
        napi_create_async_work(env, NULL, resource_name, async_filter_execute, async_filter_complete, w, &w->work) != napi_ok ||
        napi_queue_async_work(env, w->work) != napi_ok) {
        async_filter_free(env, w);
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }
    return promise;
}

#define MULTI_MASK_WORDS 4
#define MAX_MULTI_QUERIES (MULTI_MASK_WORDS * 32)

typedef struct {
    FilterNeedle needles[MAX_FILTER_NEEDLES];
    uint32_t num_needles;
    bool ignore_case;
} MultiQuery;

typedef struct {
    const char *path_arena;
    const size_t *path_offsets;
    size_t num_files;
    const uint32_t *in_masks;
    uint32_t *out_masks;
    const MultiQuery *queries;
    uint32_t num_queries;
    size_t whole_file_bytes;
    size_t batch_size;
    time_t now_sec;
    _Alignas(64) size_t next_idx;
} MultiFilterContext;

static void check_one_file_multi(
    const MultiFilterContext *ctx,
    const char *path,
    const uint32_t *req_masks,
    uint32_t *out_masks,
    uint8_t **buf_ptr,
    size_t *cap_ptr,
    uint32_t *noatime_eperms
) {
    uint32_t any_req = 0;
    for (uint32_t w = 0; w < MULTI_MASK_WORDS; w++) {
        out_masks[w] = 0;
        any_req |= req_masks[w];
    }
    if (any_req == 0) return;
    const uint8_t *data = NULL;
    size_t len = 0;
    bool known_no_nul = false;
    FCacheEntry *cache_entry = NULL;
    ReadScanStatus st = read_file_for_scan(
        path,
        ctx->whole_file_bytes,
        ctx->now_sec,
        buf_ptr,
        cap_ptr,
        noatime_eperms,
        &data,
        &len,
        &known_no_nul,
        &cache_entry
    );
    if (st == READ_SCAN_EMPTY) return;
    if (st == READ_SCAN_FALLBACK) {
        memcpy(out_masks, req_masks, MULTI_MASK_WORDS * sizeof(uint32_t));
        return;
    }

    uint32_t hits[MULTI_MASK_WORDS] = {0};
    uint32_t any_hit = 0;
    for (uint32_t w = 0; w < MULTI_MASK_WORDS; w++) {
        uint32_t rem = req_masks[w];
        uint32_t base_q = w * 32u;
        while (rem) {
            uint32_t bit = (uint32_t)__builtin_ctz(rem);
            rem &= rem - 1;
            uint32_t q = base_q + bit;
            if (q >= ctx->num_queries) break;
            const MultiQuery *mq = &ctx->queries[q];
            bool found = false;
            if (mq->ignore_case) {
                for (uint32_t k = 0; k < mq->num_needles; k++) {
                    if (contains_icase(data, len, &mq->needles[k])) { found = true; break; }
                }
            } else {
                for (uint32_t k = 0; k < mq->num_needles; k++) {
                    if (contains_exact(data, len, &mq->needles[k])) { found = true; break; }
                }
            }
            if (found) {
                hits[w] |= (1u << bit);
                any_hit = 1;
            }
        }
    }
    if (any_hit && (known_no_nul || memchr(data, 0, len) == NULL)) {
        memcpy(out_masks, hits, MULTI_MASK_WORDS * sizeof(uint32_t));
    }
    fcache_release(cache_entry);
}

static void filter_multi_worker_task(void *arg, size_t worker_id) {
    MultiFilterContext *ctx = (MultiFilterContext *)arg;
    bool use_pool_buf = worker_id < FILTER_MAX_THREADS;
    uint8_t *buf = use_pool_buf ? g_pool.filter_bufs[worker_id] : NULL;
    size_t cap = use_pool_buf ? g_pool.filter_caps[worker_id] : 0;
    if (!buf) {
        cap = 65536;
        buf = (uint8_t *)malloc(cap);
        if (!buf) cap = 0;
    }
    size_t batch = ctx->batch_size > 0 ? ctx->batch_size : FILTER_BATCH_FILES;
    uint32_t noatime_eperms = 0;
    for (;;) {
        size_t start = __atomic_fetch_add(&ctx->next_idx, batch, __ATOMIC_RELAXED);
        if (start >= ctx->num_files) break;
        size_t end = start + batch;
        if (end > ctx->num_files) end = ctx->num_files;
        for (size_t i = start; i < end; i++) {
            const char *path = ctx->path_arena + ctx->path_offsets[i];
            check_one_file_multi(
                ctx,
                path,
                &ctx->in_masks[MULTI_MASK_WORDS * i],
                &ctx->out_masks[MULTI_MASK_WORDS * i],
                &buf,
                &cap,
                &noatime_eperms
            );
        }
    }
    if (!use_pool_buf) {
        free(buf);
        return;
    }
    if (cap > FILTER_SCRATCH_MAX_KEEP) {
        free(buf);
        buf = NULL;
        cap = 0;
    }
    g_pool.filter_bufs[worker_id] = buf;
    g_pool.filter_caps[worker_id] = cap;
}

typedef struct {
    napi_async_work work;
    napi_deferred deferred;
    napi_ref paths_ref;
    napi_ref masks_ref;
    PathInput paths;
    const uint32_t *in_masks;
    uint32_t *out_masks;
    MultiQuery *queries;
    uint32_t num_queries;
    size_t whole_file_bytes;
} AsyncMultiFilterWork;

static void async_multi_filter_free(napi_env env, AsyncMultiFilterWork *w) {
    if (!w) return;
    if (w->paths_ref) napi_delete_reference(env, w->paths_ref);
    if (w->masks_ref) napi_delete_reference(env, w->masks_ref);
    if (w->work) napi_delete_async_work(env, w->work);
    path_input_free(&w->paths);
    if (w->queries) {
        for (uint32_t q = 0; q < w->num_queries; q++) {
            for (uint32_t k = 0; k < w->queries[q].num_needles; k++) {
                free(w->queries[q].needles[k].bytes);
            }
        }
        free(w->queries);
    }
    free(w->out_masks);
    free(w);
}

static void async_multi_filter_execute(napi_env env, void *data) {
    (void)env;
    AsyncMultiFilterWork *w = (AsyncMultiFilterWork *)data;
    size_t max_t = max_scan_threads();
    size_t nthreads = w->paths.count < 64 ? 1 : (w->paths.count / 64);
    if (nthreads < 1) nthreads = 1;
    if (nthreads > max_t) nthreads = max_t;
    MultiFilterContext ctx = {
        .path_arena = w->paths.arena,
        .path_offsets = w->paths.offsets,
        .num_files = w->paths.count,
        .in_masks = w->in_masks,
        .out_masks = w->out_masks,
        .queries = w->queries,
        .num_queries = w->num_queries,
        .whole_file_bytes = w->whole_file_bytes,
        .batch_size = dynamic_batch_size(w->paths.count, nthreads),
        .now_sec = time(NULL),
        .next_idx = 0,
    };
    pool_run(filter_multi_worker_task, &ctx, nthreads);
}

static void async_multi_filter_complete(napi_env env, napi_status status, void *data) {
    AsyncMultiFilterWork *w = (AsyncMultiFilterWork *)data;
    napi_value result = NULL;
    if (status == napi_ok) {
        size_t u32_count = w->paths.count * MULTI_MASK_WORDS;
        napi_value ab = NULL;
        void *ab_data = NULL;
        if (napi_create_arraybuffer(env, u32_count * sizeof(uint32_t), &ab_data, &ab) == napi_ok &&
            napi_create_typedarray(env, napi_uint32_array, u32_count, ab, 0, &result) == napi_ok) {
            if (u32_count > 0 && ab_data && w->out_masks) {
                memcpy(ab_data, w->out_masks, u32_count * sizeof(uint32_t));
            }
        } else {
            napi_get_null(env, &result);
        }
    } else {
        napi_get_null(env, &result);
    }
    napi_resolve_deferred(env, w->deferred, result);
    async_multi_filter_free(env, w);
}

static napi_value filter_files_multi_async(napi_env env, napi_callback_info info) {
    size_t argc = 5;
    napi_value argv[5];
    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 5) {
        napi_throw_type_error(env, NULL, "filterFilesMultiAsync expects (paths, fileMasks, queryNeedles, queryIgnoreCase, wholeFileBytes)");
        return NULL;
    }
    napi_deferred deferred = NULL;
    napi_value promise = NULL;
    if (napi_create_promise(env, &deferred, &promise) != napi_ok) return NULL;

    double whole_file_d = 0;
    bool is_q_arr = false;
    uint32_t num_queries = 0;
    napi_typedarray_type mask_type, icase_type;
    size_t mask_len = 0, icase_len = 0;
    void *mask_data = NULL, *icase_data = NULL;
    if (napi_get_typedarray_info(env, argv[1], &mask_type, &mask_len, &mask_data, NULL, NULL) != napi_ok ||
        mask_type != napi_uint32_array ||
        napi_is_array(env, argv[2], &is_q_arr) != napi_ok || !is_q_arr ||
        napi_get_array_length(env, argv[2], &num_queries) != napi_ok ||
        num_queries == 0 || num_queries > MAX_MULTI_QUERIES ||
        napi_get_typedarray_info(env, argv[3], &icase_type, &icase_len, &icase_data, NULL, NULL) != napi_ok ||
        icase_type != napi_uint8_array || icase_len < num_queries ||
        napi_get_value_double(env, argv[4], &whole_file_d) != napi_ok) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }
    size_t whole_file_bytes = clamp_whole_file_bytes(whole_file_d);

    AsyncMultiFilterWork *w = (AsyncMultiFilterWork *)calloc(1, sizeof(AsyncMultiFilterWork));
    if (!w) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }
    w->deferred = deferred;
    w->whole_file_bytes = whole_file_bytes;
    w->num_queries = num_queries;

    if (!extract_paths(env, argv[0], false, &w->paths) || mask_len < w->paths.count * MULTI_MASK_WORDS) {
        async_multi_filter_free(env, w);
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }
    if (w->paths.count == 0) {
        async_multi_filter_free(env, w);
        napi_value ab = NULL, empty = NULL;
        void *ab_data = NULL;
        if (napi_create_arraybuffer(env, 0, &ab_data, &ab) == napi_ok &&
            napi_create_typedarray(env, napi_uint32_array, 0, ab, 0, &empty) == napi_ok) {
            napi_resolve_deferred(env, deferred, empty);
        } else {
            napi_value null_val;
            napi_get_null(env, &null_val);
            napi_resolve_deferred(env, deferred, null_val);
        }
        return promise;
    }

    w->in_masks = (const uint32_t *)mask_data;
    w->out_masks = (uint32_t *)calloc(w->paths.count * MULTI_MASK_WORDS, sizeof(uint32_t));
    w->queries = (MultiQuery *)calloc(num_queries, sizeof(MultiQuery));
    if (!w->out_masks || !w->queries ||
        (!w->paths.owned_arena && napi_create_reference(env, argv[0], 1, &w->paths_ref) != napi_ok) ||
        napi_create_reference(env, argv[1], 1, &w->masks_ref) != napi_ok) {
        async_multi_filter_free(env, w);
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }

    const uint8_t *icase_flags = (const uint8_t *)icase_data;
    bool ok = true;
    for (uint32_t q = 0; q < num_queries && ok; q++) {
        napi_value q_arr;
        bool is_arr = false;
        uint32_t n_needles = 0;
        if (napi_get_element(env, argv[2], q, &q_arr) != napi_ok ||
            napi_is_array(env, q_arr, &is_arr) != napi_ok || !is_arr ||
            napi_get_array_length(env, q_arr, &n_needles) != napi_ok ||
            n_needles == 0 || n_needles > MAX_FILTER_NEEDLES) {
            ok = false;
            break;
        }
        bool ignore_case = icase_flags[q] != 0;
        w->queries[q].ignore_case = ignore_case;
        w->queries[q].num_needles = n_needles;
        for (uint32_t k = 0; k < n_needles; k++) {
            napi_value item;
            napi_typedarray_type type;
            size_t nlen = 0;
            void *ndata = NULL;
            if (napi_get_element(env, q_arr, k, &item) != napi_ok ||
                napi_get_typedarray_info(env, item, &type, &nlen, &ndata, NULL, NULL) != napi_ok ||
                type != napi_uint8_array ||
                !prepare_filter_needle((const uint8_t *)ndata, nlen, ignore_case, &w->queries[q].needles[k])) {
                ok = false;
                break;
            }
        }
    }

    napi_value resource_name = NULL;
    if (!ok ||
        napi_create_string_utf8(env, "pi_filter_files_multi_async", NAPI_AUTO_LENGTH, &resource_name) != napi_ok ||
        napi_create_async_work(env, NULL, resource_name, async_multi_filter_execute, async_multi_filter_complete, w, &w->work) != napi_ok ||
        napi_queue_async_work(env, w->work) != napi_ok) {
        async_multi_filter_free(env, w);
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }
    return promise;
}

typedef struct {
    napi_async_work work;
    napi_deferred deferred;
    napi_ref folders_ref;
    napi_ref stamps_ref;
    PathInput folders;
    double *stamps;
    bool first;
    double changed_before;
    bool unchanged;
} AsyncStampWork;

static void async_stamp_free(napi_env env, AsyncStampWork *w) {
    if (!w) return;
    if (w->folders_ref) napi_delete_reference(env, w->folders_ref);
    if (w->stamps_ref) napi_delete_reference(env, w->stamps_ref);
    if (w->work) napi_delete_async_work(env, w->work);
    path_input_free(&w->folders);
    free(w);
}

static void async_stamp_execute(napi_env env, void *data) {
    (void)env;
    AsyncStampWork *w = (AsyncStampWork *)data;
    StampContext ctx = {
        .path_arena = w->folders.arena,
        .path_offsets = w->folders.offsets,
        .num_folders = w->folders.count,
        .stamps = w->stamps,
        .first = w->first,
        .changed_before = w->changed_before,
        .next_idx = 0,
        .failed = 0,
    };
    size_t max_t = max_stamp_threads(w->folders.count);
    size_t nthreads = w->folders.count < 64 ? 1 : (w->folders.count / 64);
    if (nthreads < 1) nthreads = 1;
    if (nthreads > max_t) nthreads = max_t;
    pool_run(stamp_worker_task, &ctx, nthreads);
    w->unchanged = (ctx.failed == 0);
}

static void async_stamp_complete(napi_env env, napi_status status, void *data) {
    AsyncStampWork *w = (AsyncStampWork *)data;
    napi_value res = NULL;
    napi_get_boolean(env, status == napi_ok && w->unchanged, &res);
    napi_resolve_deferred(env, w->deferred, res);
    async_stamp_free(env, w);
}

static napi_value check_folder_stamps_async(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4];
    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 4) {
        napi_throw_type_error(env, NULL, "checkFolderStampsAsync expects (folders, stamps, first, changedBefore)");
        return NULL;
    }
    napi_deferred deferred = NULL;
    napi_value promise = NULL;
    if (napi_create_promise(env, &deferred, &promise) != napi_ok) return NULL;

    AsyncStampWork *w = (AsyncStampWork *)calloc(1, sizeof(AsyncStampWork));
    if (!w) {
        napi_value res;
        napi_get_boolean(env, false, &res);
        napi_resolve_deferred(env, deferred, res);
        return promise;
    }
    w->deferred = deferred;

    if (!extract_paths(env, argv[0], false, &w->folders)) {
        async_stamp_free(env, w);
        napi_value res;
        napi_get_boolean(env, false, &res);
        napi_resolve_deferred(env, deferred, res);
        return promise;
    }
    size_t num_folders = w->folders.count;
    napi_typedarray_type ta_type;
    size_t ta_len = 0;
    void *ta_data = NULL;
    if (napi_get_typedarray_info(env, argv[1], &ta_type, &ta_len, &ta_data, NULL, NULL) != napi_ok ||
        ta_type != napi_float64_array || ta_len < num_folders * 4 ||
        napi_get_value_bool(env, argv[2], &w->first) != napi_ok ||
        napi_get_value_double(env, argv[3], &w->changed_before) != napi_ok) {
        async_stamp_free(env, w);
        napi_value res;
        napi_get_boolean(env, false, &res);
        napi_resolve_deferred(env, deferred, res);
        return promise;
    }
    if (num_folders == 0) {
        async_stamp_free(env, w);
        napi_value res;
        napi_get_boolean(env, true, &res);
        napi_resolve_deferred(env, deferred, res);
        return promise;
    }
    w->stamps = (double *)ta_data;
    if ((!w->folders.owned_arena && napi_create_reference(env, argv[0], 1, &w->folders_ref) != napi_ok) ||
        napi_create_reference(env, argv[1], 1, &w->stamps_ref) != napi_ok) {
        async_stamp_free(env, w);
        napi_value res;
        napi_get_boolean(env, false, &res);
        napi_resolve_deferred(env, deferred, res);
        return promise;
    }
    napi_value resource_name = NULL;
    if (napi_create_string_utf8(env, "pi_check_folder_stamps_async", NAPI_AUTO_LENGTH, &resource_name) != napi_ok ||
        napi_create_async_work(env, NULL, resource_name, async_stamp_execute, async_stamp_complete, w, &w->work) != napi_ok ||
        napi_queue_async_work(env, w->work) != napi_ok) {
        async_stamp_free(env, w);
        napi_value res;
        napi_get_boolean(env, false, &res);
        napi_resolve_deferred(env, deferred, res);
        return promise;
    }
    return promise;
}

typedef struct {
    napi_async_work work;
    napi_deferred deferred;
    napi_ref dirs_ref;
    PathInput dirs;
    DirList *lists;
} AsyncReadDirsWork;

static void async_readdirs_free(napi_env env, AsyncReadDirsWork *w) {
    if (!w) return;
    if (w->dirs_ref) napi_delete_reference(env, w->dirs_ref);
    if (w->work) napi_delete_async_work(env, w->work);
    if (w->lists) {
        for (size_t d = 0; d < w->dirs.count; d++) dir_list_free(&w->lists[d]);
        free(w->lists);
    }
    path_input_free(&w->dirs);
    free(w);
}

static void async_readdirs_execute(napi_env env, void *data) {
    (void)env;
    AsyncReadDirsWork *w = (AsyncReadDirsWork *)data;
    if (w->dirs.count == 0) return;
    ReadDirsContext ctx = {
        .path_arena = w->dirs.arena,
        .path_offsets = w->dirs.offsets,
        .path_lens = w->dirs.lens,
        .num_dirs = w->dirs.count,
        .lists = w->lists,
        .next_idx = 0,
    };
    size_t max_t = max_dir_threads();
    size_t nthreads = w->dirs.count < 8 ? 1 : (w->dirs.count / 8);
    if (nthreads < 1) nthreads = 1;
    if (nthreads > max_t) nthreads = max_t;
    pool_run(read_dirs_worker_task, &ctx, nthreads);
}

static void async_readdirs_complete(napi_env env, napi_status status, void *data) {
    AsyncReadDirsWork *w = (AsyncReadDirsWork *)data;
    napi_value result = NULL;
    bool ok = (status == napi_ok);
    if (ok) {
        size_t num_dirs = w->dirs.count;
        size_t total_entries = 0;
        size_t total_name_bytes = 0;
        for (size_t d = 0; d < num_dirs; d++) {
            total_entries += w->lists[d].count;
            total_name_bytes += w->lists[d].names_len;
        }
        size_t packed_bytes = total_name_bytes > 0 ? (total_name_bytes - 1) : 0;
        napi_value kinds_ab = NULL, kinds_ta = NULL, offsets_ab = NULL, offsets_ta = NULL, names_ab = NULL, names_ta = NULL, flags_ab = NULL, flags_ta = NULL;
        void *kinds_data = NULL, *offsets_data = NULL, *names_data = NULL, *flags_data = NULL;
        if (napi_create_object(env, &result) == napi_ok &&
            napi_create_arraybuffer(env, total_entries, &kinds_data, &kinds_ab) == napi_ok &&
            napi_create_typedarray(env, napi_uint8_array, total_entries, kinds_ab, 0, &kinds_ta) == napi_ok &&
            napi_create_arraybuffer(env, (num_dirs + 1) * sizeof(uint32_t), &offsets_data, &offsets_ab) == napi_ok &&
            napi_create_typedarray(env, napi_uint32_array, num_dirs + 1, offsets_ab, 0, &offsets_ta) == napi_ok &&
            napi_create_arraybuffer(env, packed_bytes, &names_data, &names_ab) == napi_ok &&
            napi_create_typedarray(env, napi_uint8_array, packed_bytes, names_ab, 0, &names_ta) == napi_ok &&
            napi_create_arraybuffer(env, num_dirs, &flags_data, &flags_ab) == napi_ok &&
            napi_create_typedarray(env, napi_uint8_array, num_dirs, flags_ab, 0, &flags_ta) == napi_ok) {
            uint8_t *kinds_out = (uint8_t *)kinds_data;
            uint32_t *offsets_out = (uint32_t *)offsets_data;
            char *names_out = (char *)names_data;
            uint8_t *flags_out = (uint8_t *)flags_data;
            size_t npos = 0;
            uint32_t cursor = 0;
            for (size_t d = 0; d < num_dirs; d++) {
                offsets_out[d] = cursor;
                DirList *list = &w->lists[d];
                flags_out[d] = list->dir_flags;
                if (list->count > 0) {
                    size_t copy_len = list->names_len;
                    if (npos + copy_len > packed_bytes) copy_len = packed_bytes - npos;
                    if (copy_len > 0) memcpy(names_out + npos, list->names_buf, copy_len);
                    npos += list->names_len;
                    memcpy(kinds_out + cursor, list->kinds, list->count);
                    cursor += (uint32_t)list->count;
                }
            }
            offsets_out[num_dirs] = cursor;
            napi_set_named_property(env, result, "namesBuf", names_ta);
            napi_set_named_property(env, result, "kinds", kinds_ta);
            napi_set_named_property(env, result, "offsets", offsets_ta);
            napi_set_named_property(env, result, "dirFlags", flags_ta);
        } else {
            ok = false;
        }
    }
    if (!ok) {
        napi_get_null(env, &result);
    }
    napi_resolve_deferred(env, w->deferred, result);
    async_readdirs_free(env, w);
}

static napi_value read_dirs_batch_packed_async(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value arg;
    if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) != napi_ok || argc < 1) {
        napi_throw_type_error(env, NULL, "readDirsBatchPackedAsync expects (dirs)");
        return NULL;
    }
    napi_deferred deferred = NULL;
    napi_value promise = NULL;
    if (napi_create_promise(env, &deferred, &promise) != napi_ok) return NULL;

    AsyncReadDirsWork *w = (AsyncReadDirsWork *)calloc(1, sizeof(AsyncReadDirsWork));
    if (!w) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }
    w->deferred = deferred;

    if (!extract_paths(env, arg, true, &w->dirs)) {
        async_readdirs_free(env, w);
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }
    if (w->dirs.count > 0) {
        w->lists = (DirList *)calloc(w->dirs.count, sizeof(DirList));
        if (!w->lists) {
            async_readdirs_free(env, w);
            napi_value null_val;
            napi_get_null(env, &null_val);
            napi_resolve_deferred(env, deferred, null_val);
            return promise;
        }
    }
    if (!w->dirs.owned_arena && w->dirs.count > 0) {
        if (napi_create_reference(env, arg, 1, &w->dirs_ref) != napi_ok) {
            async_readdirs_free(env, w);
            napi_value null_val;
            napi_get_null(env, &null_val);
            napi_resolve_deferred(env, deferred, null_val);
            return promise;
        }
    }
    napi_value resource_name = NULL;
    if (napi_create_string_utf8(env, "pi_read_dirs_packed_async", NAPI_AUTO_LENGTH, &resource_name) != napi_ok ||
        napi_create_async_work(env, NULL, resource_name, async_readdirs_execute, async_readdirs_complete, w, &w->work) != napi_ok ||
        napi_queue_async_work(env, w->work) != napi_ok) {
        async_readdirs_free(env, w);
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }
    return promise;
}

// --- Single-pass native grep (grepFiles / grepFilesAsync) ---

#define GREP_REC_IS_CONTEXT 1u
#define GREP_REC_NEEDS_JS_TRUNC 2u

typedef struct {
    uint32_t line_num;
    uint8_t flags;
    uint32_t text_off;
    uint32_t text_len;
} GrepRecord;

typedef struct {
    GrepRecord *recs;
    size_t count;
    size_t cap;
    uint32_t match_count;
    char *text_buf;
    size_t text_len;
    size_t text_cap;
    uint8_t fallback;
} GrepFileResult;

typedef struct {
    uint32_t line_num;
    size_t start;
    size_t end;
} GrepLineMatch;

typedef struct {
    const char *path_arena;
    const size_t *path_offsets;
    size_t num_files;
    const FilterNeedle *needles;
    size_t num_needles;
    bool ignore_case;
    size_t whole_file_bytes;
    uint32_t limit;
    uint32_t keep_chars;
    uint32_t context;
    GrepFileResult *results;
    size_t batch_size;
    time_t now_sec;
    _Alignas(64) size_t next_idx;
    _Alignas(64) size_t stop_file;
    size_t last_match_file; // the highest index of a file whose matches `found` has
    size_t found;
} GrepContext;

static inline void atomic_lower(size_t *at, size_t value) {
    size_t cur = __atomic_load_n(at, __ATOMIC_RELAXED);
    while (value < cur && !__atomic_compare_exchange_n(at, &cur, value, true, __ATOMIC_RELEASE, __ATOMIC_RELAXED)) {}
}

static inline void atomic_raise(size_t *at, size_t value) {
    size_t cur = __atomic_load_n(at, __ATOMIC_RELAXED);
    while (value > cur && !__atomic_compare_exchange_n(at, &cur, value, true, __ATOMIC_RELEASE, __ATOMIC_RELAXED)) {}
}

static void grep_file_result_free(GrepFileResult *r) {
    free(r->recs);
    free(r->text_buf);
}

static inline bool grep_has_non_ascii(const uint8_t *p, size_t len) {
    size_t i = 0;
    while (i + 8 <= len) {
        uint64_t w;
        memcpy(&w, p + i, 8);
        if (w & 0x8080808080808080ULL) return true;
        i += 8;
    }
    for (; i < len; i++) {
        if (p[i] >= 0x80) return true;
    }
    return false;
}

static inline void grep_slice_line(
    const uint8_t *data,
    size_t start,
    size_t end,
    uint32_t keep_chars,
    size_t *out_len,
    uint8_t *out_trunc_flag
) {
    size_t raw_len = end - start;
    if (keep_chars == 0) {
        *out_len = 0;
        *out_trunc_flag = 0;
        return;
    }
    if (raw_len <= (size_t)keep_chars) {
        size_t slen = raw_len;
        if (slen > 0 && data[start + slen - 1] == '\r') slen--;
        *out_len = slen;
        *out_trunc_flag = 0;
        return;
    }
    if (!grep_has_non_ascii(data + start, (size_t)keep_chars)) {
        size_t slen = (size_t)keep_chars;
        if (slen > 0 && data[start + slen - 1] == '\r') slen--;
        *out_len = slen;
        *out_trunc_flag = 0;
        return;
    }
    size_t max_bytes = (size_t)keep_chars * 4u;
    *out_len = raw_len > max_bytes ? max_bytes : raw_len;
    *out_trunc_flag = GREP_REC_NEEDS_JS_TRUNC;
}

static bool grep_result_push(
    GrepFileResult *out,
    uint32_t line_num,
    uint8_t flags,
    const uint8_t *bytes,
    size_t len
) {
    if (out->count == out->cap) {
        size_t next_cap = out->cap ? out->cap * 2 : 16;
        GrepRecord *nr = (GrepRecord *)realloc(out->recs, next_cap * sizeof(GrepRecord));
        if (!nr) return false;
        out->recs = nr;
        out->cap = next_cap;
    }
    if (len > UINT32_MAX || out->text_len > (size_t)UINT32_MAX - len) return false;
    size_t need = out->text_len + len;
    if (need > out->text_cap) {
        size_t next_cap = out->text_cap ? out->text_cap * 2 : 512;
        while (next_cap < need) next_cap *= 2;
        char *nb = (char *)realloc(out->text_buf, next_cap);
        if (!nb) return false;
        out->text_buf = nb;
        out->text_cap = next_cap;
    }
    out->recs[out->count].line_num = line_num;
    out->recs[out->count].flags = flags;
    out->recs[out->count].text_off = (uint32_t)out->text_len;
    out->recs[out->count].text_len = (uint32_t)len;
    if (len > 0) memcpy(out->text_buf + out->text_len, bytes, len);
    out->text_len += len;
    out->count++;
    return true;
}

static void grep_one_file(
    GrepContext *ctx,
    size_t file_idx,
    const char *path,
    GrepFileResult *out,
    uint8_t **buf_ptr,
    size_t *cap_ptr,
    uint32_t *noatime_eperms
) {
    const uint8_t *data = NULL;
    size_t len = 0;
    bool known_no_nul = false;
    FCacheEntry *cache_entry = NULL;
    ReadScanStatus st = read_file_for_scan(
        path,
        ctx->whole_file_bytes,
        ctx->now_sec,
        buf_ptr,
        cap_ptr,
        noatime_eperms,
        &data,
        &len,
        &known_no_nul,
        &cache_entry
    );
    if (st == READ_SCAN_EMPTY) return;
    if (st == READ_SCAN_FALLBACK) {
        out->fallback = 1;
        return;
    }

    size_t places[MAX_FILTER_NEEDLES];
    size_t at = SIZE_MAX;
    if (ctx->num_needles == 1) {
        at = ctx->ignore_case ? find_icase(data, len, &ctx->needles[0]) : find_exact(data, len, &ctx->needles[0]);
    } else {
        for (size_t k = 0; k < ctx->num_needles; k++) {
            size_t p = ctx->ignore_case
                ? find_icase(data, len, &ctx->needles[k])
                : find_exact(data, len, &ctx->needles[k]);
            places[k] = p;
            if (p < at) at = p;
        }
    }
    if (at == SIZE_MAX || (!known_no_nul && memchr(data, 0, len) != NULL)) {
        fcache_release(cache_entry);
        return;
    }

    GrepLineMatch stack_matches[64];
    GrepLineMatch *matches = stack_matches;
    size_t m_cap = 64;
    size_t mc = 0;
    uint32_t line_num = 1;
    size_t counted_pos = 0;
    uint32_t limit = ctx->limit;

    while (at != SIZE_MAX && mc < (size_t)limit) {
        size_t line_start = at;
        while (line_start > 0 && data[line_start - 1] != '\n') line_start--;
        const uint8_t *nl = (const uint8_t *)memchr(data + at, '\n', len - at);
        size_t line_end = nl ? (size_t)(nl - data) : len;
        if (line_start > counted_pos) {
            line_num += (uint32_t)count_lf_fast(data + counted_pos, line_start - counted_pos);
            counted_pos = line_start;
        }
        if (mc == m_cap) {
            size_t next_cap = m_cap * 2;
            GrepLineMatch *grown;
            if (matches == stack_matches) {
                grown = (GrepLineMatch *)malloc(next_cap * sizeof(GrepLineMatch));
                if (grown) memcpy(grown, stack_matches, mc * sizeof(GrepLineMatch));
            } else {
                grown = (GrepLineMatch *)realloc(matches, next_cap * sizeof(GrepLineMatch));
            }
            if (!grown) {
                if (matches != stack_matches) free(matches);
                fcache_release(cache_entry);
                out->fallback = 1;
                return;
            }
            matches = grown;
            m_cap = next_cap;
        }
        matches[mc].line_num = line_num;
        matches[mc].start = line_start;
        matches[mc].end = line_end;
        mc++;
        if (line_end >= len || mc >= (size_t)limit) break;
        size_t next_from = line_end + 1;
        if (ctx->num_needles == 1) {
            size_t rel = ctx->ignore_case
                ? find_icase(data + next_from, len - next_from, &ctx->needles[0])
                : find_exact(data + next_from, len - next_from, &ctx->needles[0]);
            at = rel == SIZE_MAX ? SIZE_MAX : next_from + rel;
        } else {
            at = SIZE_MAX;
            for (size_t k = 0; k < ctx->num_needles; k++) {
                size_t p = places[k];
                if (p != SIZE_MAX && p < next_from) {
                    size_t rel = ctx->ignore_case
                        ? find_icase(data + next_from, len - next_from, &ctx->needles[k])
                        : find_exact(data + next_from, len - next_from, &ctx->needles[k]);
                    p = rel == SIZE_MAX ? SIZE_MAX : next_from + rel;
                    places[k] = p;
                }
                if (p < at) at = p;
            }
        }
    }

    out->match_count = (uint32_t)mc;

    if (ctx->context == 0) {
        for (size_t m = 0; m < mc; m++) {
            size_t slen = 0;
            uint8_t tflag = 0;
            grep_slice_line(data, matches[m].start, matches[m].end, ctx->keep_chars, &slen, &tflag);
            if (!grep_result_push(out, matches[m].line_num, tflag, data + matches[m].start, slen)) {
                grep_file_result_free(out);
                memset(out, 0, sizeof(*out));
                out->fallback = 1;
                break;
            }
        }
    } else {
        typedef struct { uint32_t from; uint32_t to; size_t first_match; } LineRange;
        LineRange stack_ranges[64];
        LineRange *ranges = mc <= 64 ? stack_ranges : (LineRange *)malloc(mc * sizeof(LineRange));
        if (!ranges) {
            if (matches != stack_matches) free(matches);
            fcache_release(cache_entry);
            out->fallback = 1;
            return;
        }
        size_t r_count = 0;
        uint32_t c = ctx->context;
        for (size_t m = 0; m < mc; m++) {
            uint32_t ln = matches[m].line_num;
            uint32_t from = ln > c ? (ln - c) : 1u;
            uint32_t to = ln + c;
            if (r_count > 0 && from <= ranges[r_count - 1].to + 1u) {
                if (to > ranges[r_count - 1].to) ranges[r_count - 1].to = to;
            } else {
                ranges[r_count].from = from;
                ranges[r_count].to = to;
                ranges[r_count].first_match = m;
                r_count++;
            }
        }
        size_t m_idx = 0;
        bool push_ok = true;
        for (size_t r_idx = 0; r_idx < r_count && push_ok; r_idx++) {
            uint32_t from = ranges[r_idx].from;
            uint32_t to = ranges[r_idx].to;
            const GrepLineMatch *fm = &matches[ranges[r_idx].first_match];
            size_t pos = fm->start;
            uint32_t cur_line = fm->line_num;
            // Walk backward at most `context` lines from the first match in this range instead of scanning from byte 0.
            while (cur_line > from && pos > 0) {
                pos--; // step over preceding '\n'
                while (pos > 0 && data[pos - 1] != '\n') pos--;
                cur_line--;
            }
            while (pos < len && cur_line <= to) {
                const uint8_t *nl = (const uint8_t *)memchr(data + pos, '\n', len - pos);
                size_t end = nl ? (size_t)(nl - data) : len;
                bool is_match = false;
                while (m_idx < mc && matches[m_idx].line_num < cur_line) m_idx++;
                if (m_idx < mc && matches[m_idx].line_num == cur_line) {
                    is_match = true;
                    m_idx++;
                }
                size_t slen = 0;
                uint8_t tflag = 0;
                grep_slice_line(data, pos, end, ctx->keep_chars, &slen, &tflag);
                uint8_t flags = (is_match ? 0u : GREP_REC_IS_CONTEXT) | tflag;
                if (!grep_result_push(out, cur_line, flags, data + pos, slen)) {
                    push_ok = false;
                    break;
                }
                cur_line++;
                if (!nl) break;
                pos = end + 1;
            }
        }
        if (ranges != stack_ranges) free(ranges);
        if (!push_ok) {
            grep_file_result_free(out);
            memset(out, 0, sizeof(*out));
            out->fallback = 1;
        }
    }

    if (!out->fallback) {
        if (mc >= (size_t)limit) {
            atomic_lower(&ctx->stop_file, file_idx + 1);
        } else {
            // The files up to the last one with matches have enough of them together: none after it is needed.
            atomic_raise(&ctx->last_match_file, file_idx);
            if (__atomic_add_fetch(&ctx->found, mc, __ATOMIC_ACQ_REL) >= (size_t)limit) {
                atomic_lower(&ctx->stop_file, __atomic_load_n(&ctx->last_match_file, __ATOMIC_ACQUIRE) + 1);
            }
        }
    }

    if (matches != stack_matches) free(matches);
    fcache_release(cache_entry);
}

static void grep_worker_task(void *arg, size_t worker_id) {
    GrepContext *ctx = (GrepContext *)arg;
    bool use_pool_buf = worker_id < FILTER_MAX_THREADS;
    uint8_t *buf = use_pool_buf ? g_pool.filter_bufs[worker_id] : NULL;
    size_t cap = use_pool_buf ? g_pool.filter_caps[worker_id] : 0;
    if (!buf) {
        cap = 65536;
        buf = (uint8_t *)malloc(cap);
        if (!buf) cap = 0;
    }
    size_t batch = ctx->batch_size > 0 ? ctx->batch_size : FILTER_BATCH_FILES;
    uint32_t noatime_eperms = 0;
    for (;;) {
        size_t stop = __atomic_load_n(&ctx->stop_file, __ATOMIC_ACQUIRE);
        size_t start = __atomic_fetch_add(&ctx->next_idx, batch, __ATOMIC_RELAXED);
        if (start >= ctx->num_files || start >= stop) break;
        size_t end = start + batch;
        if (end > ctx->num_files) end = ctx->num_files;
        if (end > stop) end = stop;
        for (size_t i = start; i < end; i++) {
            if (i >= __atomic_load_n(&ctx->stop_file, __ATOMIC_ACQUIRE)) break;
            const char *path = ctx->path_arena + ctx->path_offsets[i];
            grep_one_file(ctx, i, path, &ctx->results[i], &buf, &cap, &noatime_eperms);
        }
    }
    if (!use_pool_buf) {
        free(buf);
        return;
    }
    if (cap > FILTER_SCRATCH_MAX_KEEP) {
        free(buf);
        buf = NULL;
        cap = 0;
    }
    g_pool.filter_bufs[worker_id] = buf;
    g_pool.filter_caps[worker_id] = cap;
}

static napi_value build_grep_napi_result(
    napi_env env,
    size_t num_files,
    GrepFileResult *results,
    uint32_t limit,
    uint32_t context
) {
    size_t total_recs = 0;
    size_t total_text_bytes = 0;
    size_t total_fallbacks = 0;
    bool seen_fallback = false;
    bool limit_reached = false;
    uint32_t running_matches = 0;
    size_t files_used = num_files;

    for (size_t f = 0; f < num_files; f++) {
        GrepFileResult *r = &results[f];
        if (r->fallback) {
            seen_fallback = true;
            total_fallbacks++;
            continue;
        }
        if (r->count == 0) continue;
        if (!seen_fallback) {
            uint32_t rem = limit > running_matches ? (limit - running_matches) : 0u;
            if (rem == 0) {
                limit_reached = true;
                files_used = f;
                break;
            }
            if (r->match_count > rem) {
                uint32_t kept_matches = 0;
                uint32_t last_kept_line = 0;
                size_t keep_recs = 0;
                size_t keep_bytes = 0;
                for (size_t j = 0; j < r->count; j++) {
                    bool is_ctx = (r->recs[j].flags & GREP_REC_IS_CONTEXT) != 0;
                    if (!is_ctx) {
                        if (kept_matches < rem) {
                            kept_matches++;
                            last_kept_line = r->recs[j].line_num;
                            keep_recs = j + 1;
                            keep_bytes += r->recs[j].text_len;
                        } else if (context > 0 && r->recs[j].line_num <= last_kept_line + context) {
                            r->recs[j].flags |= GREP_REC_IS_CONTEXT;
                            keep_recs = j + 1;
                            keep_bytes += r->recs[j].text_len;
                        } else {
                            break;
                        }
                    } else {
                        if (kept_matches < rem || (context > 0 && r->recs[j].line_num <= last_kept_line + context)) {
                            keep_recs = j + 1;
                            keep_bytes += r->recs[j].text_len;
                        } else {
                            break;
                        }
                    }
                }
                r->count = keep_recs;
                r->text_len = keep_bytes;
                running_matches = limit;
                total_recs += keep_recs;
                total_text_bytes += keep_bytes;
                limit_reached = true;
                files_used = f + 1;
                break;
            }
            running_matches += r->match_count;
            total_recs += r->count;
            total_text_bytes += r->text_len;
            if (running_matches >= limit) {
                limit_reached = true;
                files_used = f + 1;
                break;
            }
        } else {
            total_recs += r->count;
            total_text_bytes += r->text_len;
        }
    }

    if (total_text_bytes > (size_t)UINT32_MAX) return NULL;
    napi_value obj = NULL;
    napi_value fi_ab = NULL, fi_ta = NULL, ln_ab = NULL, ln_ta = NULL;
    napi_value rf_ab = NULL, rf_ta = NULL, to_ab = NULL, to_ta = NULL;
    napi_value tb_ab = NULL, tb_ta = NULL, fb_ab = NULL, fb_ta = NULL;
    napi_value lr_val = NULL;
    void *fi_data = NULL, *ln_data = NULL, *rf_data = NULL, *to_data = NULL, *tb_data = NULL, *fb_data = NULL;

    if (napi_create_object(env, &obj) != napi_ok ||
        napi_create_arraybuffer(env, total_recs * sizeof(uint32_t), &fi_data, &fi_ab) != napi_ok ||
        napi_create_typedarray(env, napi_uint32_array, total_recs, fi_ab, 0, &fi_ta) != napi_ok ||
        napi_create_arraybuffer(env, total_recs * sizeof(uint32_t), &ln_data, &ln_ab) != napi_ok ||
        napi_create_typedarray(env, napi_uint32_array, total_recs, ln_ab, 0, &ln_ta) != napi_ok ||
        napi_create_arraybuffer(env, total_recs, &rf_data, &rf_ab) != napi_ok ||
        napi_create_typedarray(env, napi_uint8_array, total_recs, rf_ab, 0, &rf_ta) != napi_ok ||
        napi_create_arraybuffer(env, (total_recs + 1) * sizeof(uint32_t), &to_data, &to_ab) != napi_ok ||
        napi_create_typedarray(env, napi_uint32_array, total_recs + 1, to_ab, 0, &to_ta) != napi_ok ||
        napi_create_arraybuffer(env, total_text_bytes, &tb_data, &tb_ab) != napi_ok ||
        napi_create_typedarray(env, napi_uint8_array, total_text_bytes, tb_ab, 0, &tb_ta) != napi_ok ||
        napi_create_arraybuffer(env, total_fallbacks * sizeof(uint32_t), &fb_data, &fb_ab) != napi_ok ||
        napi_create_typedarray(env, napi_uint32_array, total_fallbacks, fb_ab, 0, &fb_ta) != napi_ok ||
        napi_get_boolean(env, limit_reached, &lr_val) != napi_ok) {
        return NULL;
    }

    uint32_t *fi_out = (uint32_t *)fi_data;
    uint32_t *ln_out = (uint32_t *)ln_data;
    uint8_t *rf_out = (uint8_t *)rf_data;
    uint32_t *to_out = (uint32_t *)to_data;
    char *tb_out = (char *)tb_data;
    uint32_t *fb_out = (uint32_t *)fb_data;

    size_t rec_pos = 0;
    size_t txt_pos = 0;
    size_t fb_pos = 0;
    for (size_t f = 0; f < files_used; f++) {
        GrepFileResult *r = &results[f];
        if (r->fallback) {
            fb_out[fb_pos++] = (uint32_t)f;
            continue;
        }
        for (size_t j = 0; j < r->count; j++) {
            const GrepRecord *rec = &r->recs[j];
            fi_out[rec_pos] = (uint32_t)f;
            ln_out[rec_pos] = rec->line_num;
            rf_out[rec_pos] = rec->flags;
            to_out[rec_pos] = (uint32_t)txt_pos;
            if (rec->text_len > 0) {
                memcpy(tb_out + txt_pos, r->text_buf + rec->text_off, rec->text_len);
                txt_pos += rec->text_len;
            }
            rec_pos++;
        }
    }
    to_out[rec_pos] = (uint32_t)txt_pos;

    napi_set_named_property(env, obj, "fileIndices", fi_ta);
    napi_set_named_property(env, obj, "lineNumbers", ln_ta);
    napi_set_named_property(env, obj, "recordFlags", rf_ta);
    napi_set_named_property(env, obj, "textOffsets", to_ta);
    napi_set_named_property(env, obj, "textBuf", tb_ta);
    napi_set_named_property(env, obj, "fallbackIndices", fb_ta);
    napi_set_named_property(env, obj, "limitReached", lr_val);
    return obj;
}

static bool prepare_grep_needles(
    napi_env env,
    napi_value arr,
    bool ignore_case,
    FilterNeedle *out_needles,
    uint32_t *out_num
) {
    bool is_arr = false;
    uint32_t num_needles = 0;
    if (napi_is_array(env, arr, &is_arr) != napi_ok || !is_arr ||
        napi_get_array_length(env, arr, &num_needles) != napi_ok ||
        num_needles == 0 || num_needles > MAX_FILTER_NEEDLES) {
        return false;
    }
    for (uint32_t k = 0; k < num_needles; k++) {
        napi_value item;
        napi_typedarray_type type;
        size_t nlen = 0;
        void *ndata = NULL;
        if (napi_get_element(env, arr, k, &item) != napi_ok ||
            napi_get_typedarray_info(env, item, &type, &nlen, &ndata, NULL, NULL) != napi_ok ||
            type != napi_uint8_array || nlen == 0 ||
            memchr(ndata, '\n', nlen) != NULL || memchr(ndata, '\0', nlen) != NULL ||
            !prepare_filter_needle((const uint8_t *)ndata, nlen, ignore_case, &out_needles[k])) {
            for (uint32_t j = 0; j < k; j++) free(out_needles[j].bytes);
            return false;
        }
    }
    *out_num = num_needles;
    return true;
}

static napi_value grep_files(napi_env env, napi_callback_info info) {
    size_t argc = 7;
    napi_value argv[7];
    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 7) {
        napi_throw_type_error(env, NULL, "grepFiles expects (paths, needles, ignoreCase, wholeFileBytes, limit, keepChars, context)");
        return NULL;
    }
    bool ignore_case = false;
    double whole_file_d = 0, limit_d = 0, keep_d = 0, ctx_d = 0;
    if (napi_get_value_bool(env, argv[2], &ignore_case) != napi_ok ||
        napi_get_value_double(env, argv[3], &whole_file_d) != napi_ok ||
        napi_get_value_double(env, argv[4], &limit_d) != napi_ok ||
        napi_get_value_double(env, argv[5], &keep_d) != napi_ok ||
        napi_get_value_double(env, argv[6], &ctx_d) != napi_ok) {
        napi_throw_type_error(env, NULL, "invalid grepFiles arguments");
        return NULL;
    }
    if (!(whole_file_d > 0.0) || !isfinite(whole_file_d)) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        return null_val;
    }
    const double max_whole_file = 256.0 * 1024.0 * 1024.0;
    size_t whole_file_bytes = (size_t)(whole_file_d > max_whole_file ? max_whole_file : whole_file_d);
    uint32_t limit = (limit_d > 0.0 && isfinite(limit_d)) ? (limit_d > 1000000.0 ? 1000000u : (uint32_t)limit_d) : 0u;
    uint32_t keep_chars = (keep_d > 0.0 && isfinite(keep_d)) ? (keep_d > 1000000.0 ? 1000000u : (uint32_t)keep_d) : 0u;
    uint32_t context = (ctx_d > 0.0 && isfinite(ctx_d)) ? (ctx_d > 10000.0 ? 10000u : (uint32_t)ctx_d) : 0u;

    FilterNeedle needles[MAX_FILTER_NEEDLES];
    memset(needles, 0, sizeof(needles));
    uint32_t num_needles = 0;
    if (!prepare_grep_needles(env, argv[1], ignore_case, needles, &num_needles)) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        return null_val;
    }

    PathInput paths;
    if (!extract_paths(env, argv[0], false, &paths)) {
        path_input_free(&paths);
        for (uint32_t k = 0; k < num_needles; k++) free(needles[k].bytes);
        napi_value null_val;
        napi_get_null(env, &null_val);
        return null_val;
    }
    size_t num_files = paths.count;
    if (num_files == 0 || limit == 0) {
        path_input_free(&paths);
        for (uint32_t k = 0; k < num_needles; k++) free(needles[k].bytes);
        return build_grep_napi_result(env, 0, NULL, limit, context);
    }

    GrepFileResult *results = (GrepFileResult *)calloc(num_files, sizeof(GrepFileResult));
    if (!results) {
        path_input_free(&paths);
        for (uint32_t k = 0; k < num_needles; k++) free(needles[k].bytes);
        napi_value null_val;
        napi_get_null(env, &null_val);
        return null_val;
    }

    size_t max_t = max_scan_threads();
    size_t nthreads = num_files < 64 ? 1 : (num_files / 64);
    if (nthreads < 1) nthreads = 1;
    if (nthreads > max_t) nthreads = max_t;

    GrepContext ctx = {
        .path_arena = paths.arena,
        .path_offsets = paths.offsets,
        .num_files = num_files,
        .needles = needles,
        .num_needles = num_needles,
        .ignore_case = ignore_case,
        .whole_file_bytes = whole_file_bytes,
        .limit = limit,
        .keep_chars = keep_chars,
        .context = context,
        .results = results,
        .batch_size = dynamic_batch_size(num_files, nthreads),
        .now_sec = time(NULL),
        .next_idx = 0,
        .stop_file = num_files,
    };
    pool_run(grep_worker_task, &ctx, nthreads);

    napi_value ret = build_grep_napi_result(env, num_files, results, limit, context);
    for (size_t f = 0; f < num_files; f++) grep_file_result_free(&results[f]);
    free(results);
    path_input_free(&paths);
    for (uint32_t k = 0; k < num_needles; k++) free(needles[k].bytes);
    if (!ret) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        return null_val;
    }
    return ret;
}

typedef struct {
    napi_async_work work;
    napi_deferred deferred;
    napi_ref paths_ref;
    PathInput paths;
    FilterNeedle needles[MAX_FILTER_NEEDLES];
    uint32_t num_needles;
    bool ignore_case;
    size_t whole_file_bytes;
    uint32_t limit;
    uint32_t keep_chars;
    uint32_t context;
    GrepFileResult *results;
} AsyncGrepWork;

static void async_grep_free(napi_env env, AsyncGrepWork *w) {
    if (!w) return;
    if (w->paths_ref) napi_delete_reference(env, w->paths_ref);
    if (w->work) napi_delete_async_work(env, w->work);
    if (w->results) {
        for (size_t f = 0; f < w->paths.count; f++) grep_file_result_free(&w->results[f]);
        free(w->results);
    }
    path_input_free(&w->paths);
    for (uint32_t k = 0; k < w->num_needles; k++) free(w->needles[k].bytes);
    free(w);
}

static void async_grep_execute(napi_env env, void *data) {
    (void)env;
    AsyncGrepWork *w = (AsyncGrepWork *)data;
    if (w->paths.count == 0 || w->limit == 0) return;
    size_t max_t = max_scan_threads();
    size_t nthreads = w->paths.count < 64 ? 1 : (w->paths.count / 64);
    if (nthreads < 1) nthreads = 1;
    if (nthreads > max_t) nthreads = max_t;
    GrepContext ctx = {
        .path_arena = w->paths.arena,
        .path_offsets = w->paths.offsets,
        .num_files = w->paths.count,
        .needles = w->needles,
        .num_needles = w->num_needles,
        .ignore_case = w->ignore_case,
        .whole_file_bytes = w->whole_file_bytes,
        .limit = w->limit,
        .keep_chars = w->keep_chars,
        .context = w->context,
        .results = w->results,
        .batch_size = dynamic_batch_size(w->paths.count, nthreads),
        .now_sec = time(NULL),
        .next_idx = 0,
        .stop_file = w->paths.count,
    };
    pool_run(grep_worker_task, &ctx, nthreads);
}

static void async_grep_complete(napi_env env, napi_status status, void *data) {
    AsyncGrepWork *w = (AsyncGrepWork *)data;
    napi_value result = NULL;
    if (status == napi_ok) {
        result = build_grep_napi_result(env, w->paths.count, w->results, w->limit, w->context);
    }
    if (!result) napi_get_null(env, &result);
    napi_resolve_deferred(env, w->deferred, result);
    async_grep_free(env, w);
}

static napi_value grep_files_async(napi_env env, napi_callback_info info) {
    size_t argc = 7;
    napi_value argv[7];
    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 7) {
        napi_throw_type_error(env, NULL, "grepFilesAsync expects (paths, needles, ignoreCase, wholeFileBytes, limit, keepChars, context)");
        return NULL;
    }
    napi_deferred deferred = NULL;
    napi_value promise = NULL;
    if (napi_create_promise(env, &deferred, &promise) != napi_ok) return NULL;

    bool ignore_case = false;
    double whole_file_d = 0, limit_d = 0, keep_d = 0, ctx_d = 0;
    if (napi_get_value_bool(env, argv[2], &ignore_case) != napi_ok ||
        napi_get_value_double(env, argv[3], &whole_file_d) != napi_ok ||
        napi_get_value_double(env, argv[4], &limit_d) != napi_ok ||
        napi_get_value_double(env, argv[5], &keep_d) != napi_ok ||
        napi_get_value_double(env, argv[6], &ctx_d) != napi_ok ||
        !(whole_file_d > 0.0) || !isfinite(whole_file_d)) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }

    AsyncGrepWork *w = (AsyncGrepWork *)calloc(1, sizeof(AsyncGrepWork));
    if (!w) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }
    const double max_whole_file = 256.0 * 1024.0 * 1024.0;
    w->deferred = deferred;
    w->ignore_case = ignore_case;
    w->whole_file_bytes = (size_t)(whole_file_d > max_whole_file ? max_whole_file : whole_file_d);
    w->limit = (limit_d > 0.0 && isfinite(limit_d)) ? (limit_d > 1000000.0 ? 1000000u : (uint32_t)limit_d) : 0u;
    w->keep_chars = (keep_d > 0.0 && isfinite(keep_d)) ? (keep_d > 1000000.0 ? 1000000u : (uint32_t)keep_d) : 0u;
    w->context = (ctx_d > 0.0 && isfinite(ctx_d)) ? (ctx_d > 10000.0 ? 10000u : (uint32_t)ctx_d) : 0u;

    if (!prepare_grep_needles(env, argv[1], ignore_case, w->needles, &w->num_needles) ||
        !extract_paths(env, argv[0], false, &w->paths)) {
        async_grep_free(env, w);
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }
    if (w->paths.count == 0 || w->limit == 0) {
        napi_value empty = build_grep_napi_result(env, 0, NULL, w->limit, w->context);
        async_grep_free(env, w);
        if (!empty) napi_get_null(env, &empty);
        napi_resolve_deferred(env, deferred, empty);
        return promise;
    }
    w->results = (GrepFileResult *)calloc(w->paths.count, sizeof(GrepFileResult));
    if (!w->results || (!w->paths.owned_arena && napi_create_reference(env, argv[0], 1, &w->paths_ref) != napi_ok)) {
        async_grep_free(env, w);
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }
    napi_value resource_name = NULL;
    if (napi_create_string_utf8(env, "pi_grep_files_async", NAPI_AUTO_LENGTH, &resource_name) != napi_ok ||
        napi_create_async_work(env, NULL, resource_name, async_grep_execute, async_grep_complete, w, &w->work) != napi_ok ||
        napi_queue_async_work(env, w->work) != napi_ok) {
        async_grep_free(env, w);
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }
    return promise;
}

// --- Single-shot ls directory reader (readDirLs) ---
// kinds: 0 = non-dir (file/fifo/sock/dev), 1 = dir, 2 = broken symlink / unstatable, 3 = deferred (needs JS stat).

static const char *errno_to_code(int err) {
    switch (err) {
        case ENOENT: return "ENOENT";
        case ENOTDIR: return "ENOTDIR";
        case EACCES: return "EACCES";
        case EPERM: return "EPERM";
        case EISDIR: return "EISDIR";
        case ELOOP: return "ELOOP";
        case ENAMETOOLONG: return "ENAMETOOLONG";
        default: return "EIO";
    }
}

static napi_value read_dir_ls(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 1) {
        napi_throw_type_error(env, NULL, "readDirLs expects (dirPath, maxEagerStats?)");
        return NULL;
    }
    size_t path_len = 0;
    if (napi_get_value_string_utf8(env, argv[0], NULL, 0, &path_len) != napi_ok) {
        napi_throw_type_error(env, NULL, "dirPath must be a string");
        return NULL;
    }
    size_t max_eager_stats = 1024;
    if (argc >= 2) {
        double d = 0;
        if (napi_get_value_double(env, argv[1], &d) == napi_ok && d >= 0.0 && isfinite(d)) {
            max_eager_stats = d > 1000000.0 ? 1000000u : (size_t)d;
        }
    }
    char stack_path[1024];
    char *dir_path = path_len + 1 <= sizeof(stack_path) ? stack_path : (char *)malloc(path_len + 1);
    if (!dir_path) return NULL;
    size_t copied = 0;
    if (napi_get_value_string_utf8(env, argv[0], dir_path, path_len + 1, &copied) != napi_ok) {
        if (dir_path != stack_path) free(dir_path);
        return NULL;
    }

    int fd = open(dir_path, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (fd < 0) {
        int err = errno;
        if (dir_path != stack_path) free(dir_path);
        napi_value obj = NULL, code_v = NULL, msg_v = NULL;
        if (napi_create_object(env, &obj) != napi_ok ||
            napi_create_string_utf8(env, errno_to_code(err), NAPI_AUTO_LENGTH, &code_v) != napi_ok ||
            napi_create_string_utf8(env, strerror(err), NAPI_AUTO_LENGTH, &msg_v) != napi_ok) {
            return NULL;
        }
        napi_set_named_property(env, obj, "errorCode", code_v);
        napi_set_named_property(env, obj, "errorMessage", msg_v);
        return obj;
    }

    DirList list;
    memset(&list, 0, sizeof(list));
    bool searchable_checked = false;
    bool searchable_ok = false;
    size_t eager_stats = 0;
    bool ok = true;

#ifdef __linux__
    uint8_t *scratch = (uint8_t *)malloc(DIR_GETDENTS_BUF_BYTES);
    if (!scratch) {
        close(fd);
        if (dir_path != stack_path) free(dir_path);
        return NULL;
    }
    for (;;) {
        long nread = syscall(SYS_getdents64, fd, scratch, DIR_GETDENTS_BUF_BYTES);
        if (nread < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (nread == 0) break;
        long pos = 0;
        while (pos < nread) {
            const LinuxDirent64 *de = (const LinuxDirent64 *)(scratch + pos);
            pos += de->d_reclen;
            const char *name = de->d_name;
            if (name[0] == '.' && (name[1] == '\0' || (name[1] == '.' && name[2] == '\0'))) continue;
            uint8_t dt = de->d_type;
            uint8_t kind = 3;
            if (searchable_checked && !searchable_ok) {
                kind = 2;
            } else if (dt == DT_LNK || dt == DT_UNKNOWN) {
                if (eager_stats < max_eager_stats) {
                    struct stat st;
                    eager_stats++;
                    if (fstatat(fd, name, &st, 0) == 0) {
                        kind = S_ISDIR(st.st_mode) ? 1u : 0u;
                        searchable_checked = true;
                        searchable_ok = true;
                    } else if (errno == EACCES) {
                        kind = 2;
                        if (!searchable_checked) {
                            if (fstatat(fd, name, &st, AT_SYMLINK_NOFOLLOW) == 0) {
                                searchable_checked = true;
                                searchable_ok = true;
                            } else if (errno == EACCES) {
                                searchable_checked = true;
                                searchable_ok = false;
                            }
                        }
                    } else {
                        kind = 2;
                    }
                } else {
                    kind = 3;
                }
            } else {
                if (!searchable_checked) {
                    struct stat st;
                    if (fstatat(fd, name, &st, 0) == 0) {
                        searchable_checked = true;
                        searchable_ok = true;
                        kind = S_ISDIR(st.st_mode) ? 1u : 0u;
                    } else if (errno == EACCES) {
                        searchable_checked = true;
                        searchable_ok = false;
                        kind = 2;
                    } else {
                        kind = 2;
                    }
                } else {
                    kind = (dt == DT_DIR) ? 1u : 0u;
                }
            }
            if (!dir_list_push(&list, name, strlen(name), kind)) {
                ok = false;
                break;
            }
        }
        if (!ok) break;
    }
    free(scratch);
    close(fd);
#else
    DIR *dp = fdopendir(fd);
    if (!dp) {
        int err = errno;
        close(fd);
        if (dir_path != stack_path) free(dir_path);
        napi_value obj = NULL, code_v = NULL, msg_v = NULL;
        if (napi_create_object(env, &obj) != napi_ok ||
            napi_create_string_utf8(env, errno_to_code(err), NAPI_AUTO_LENGTH, &code_v) != napi_ok ||
            napi_create_string_utf8(env, strerror(err), NAPI_AUTO_LENGTH, &msg_v) != napi_ok) {
            return NULL;
        }
        napi_set_named_property(env, obj, "errorCode", code_v);
        napi_set_named_property(env, obj, "errorMessage", msg_v);
        return obj;
    }
    struct dirent *de;
    while ((de = readdir(dp)) != NULL) {
        const char *name = de->d_name;
        if (name[0] == '.' && (name[1] == '\0' || (name[1] == '.' && name[2] == '\0'))) continue;
        uint8_t dt = de->d_type;
        uint8_t kind = 3;
        if (searchable_checked && !searchable_ok) {
            kind = 2;
        } else if (dt == DT_LNK || dt == DT_UNKNOWN) {
            if (eager_stats < max_eager_stats) {
                struct stat st;
                eager_stats++;
                if (fstatat(fd, name, &st, 0) == 0) {
                    kind = S_ISDIR(st.st_mode) ? 1u : 0u;
                    searchable_checked = true;
                    searchable_ok = true;
                } else if (errno == EACCES) {
                    kind = 2;
                    if (!searchable_checked) {
                        if (fstatat(fd, name, &st, AT_SYMLINK_NOFOLLOW) == 0) {
                            searchable_checked = true;
                            searchable_ok = true;
                        } else if (errno == EACCES) {
                            searchable_checked = true;
                            searchable_ok = false;
                        }
                    }
                } else {
                    kind = 2;
                }
            } else {
                kind = 3;
            }
        } else {
            if (!searchable_checked) {
                struct stat st;
                if (fstatat(fd, name, &st, 0) == 0) {
                    searchable_checked = true;
                    searchable_ok = true;
                    kind = S_ISDIR(st.st_mode) ? 1u : 0u;
                } else if (errno == EACCES) {
                    searchable_checked = true;
                    searchable_ok = false;
                    kind = 2;
                } else {
                    kind = 2;
                }
            } else {
                kind = (dt == DT_DIR) ? 1u : 0u;
            }
        }
        if (!dir_list_push(&list, name, strlen(name), kind)) {
            ok = false;
            break;
        }
    }
    closedir(dp);
#endif
    if (dir_path != stack_path) free(dir_path);

    napi_value result = NULL;
    if (ok) {
        size_t packed_bytes = list.names_len > 0 ? (list.names_len - 1) : 0;
        napi_value names_ab = NULL, names_ta = NULL, kinds_ab = NULL, kinds_ta = NULL;
        void *names_data = NULL, *kinds_data = NULL;
        if (napi_create_object(env, &result) == napi_ok &&
            napi_create_arraybuffer(env, packed_bytes, &names_data, &names_ab) == napi_ok &&
            napi_create_typedarray(env, napi_uint8_array, packed_bytes, names_ab, 0, &names_ta) == napi_ok &&
            napi_create_arraybuffer(env, list.count, &kinds_data, &kinds_ab) == napi_ok &&
            napi_create_typedarray(env, napi_uint8_array, list.count, kinds_ab, 0, &kinds_ta) == napi_ok) {
            if (packed_bytes > 0) memcpy(names_data, list.names_buf, packed_bytes);
            if (list.count > 0) memcpy(kinds_data, list.kinds, list.count);
            napi_set_named_property(env, result, "namesBuf", names_ta);
            napi_set_named_property(env, result, "kinds", kinds_ta);
        } else {
            ok = false;
        }
    }
    dir_list_free(&list);
    if (!ok) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        return null_val;
    }
    return result;
}

// --- 1-hop small regular file reader for read tool (readFileSmallAsync) ---

static bool looks_like_image_header(const uint8_t *b, size_t n) {
    if (n >= 4 && b[0] == 0x89 && b[1] == 'P' && b[2] == 'N' && b[3] == 'G') return true;
    if (n >= 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF) return true;
    if (n >= 4 && b[0] == 'G' && b[1] == 'I' && b[2] == 'F' && b[3] == '8') return true;
    if (n >= 12 && b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F' &&
        b[8] == 'W' && b[9] == 'E' && b[10] == 'B' && b[11] == 'P') return true;
    return false;
}

typedef struct {
    napi_async_work work;
    napi_deferred deferred;
    char *path;
    size_t max_bytes;
    size_t head_limit_bytes;
    int status; // 0 = ok, 1 = fallback, 2 = error
    int err_no;
    uint8_t *buf;
    size_t file_size;
    size_t copy_len;
    size_t total_newlines;
    size_t first_line_bytes;
    bool truncated_to_head;
    bool ends_with_newline;
} AsyncReadSmallWork;

static void async_read_small_free(napi_env env, AsyncReadSmallWork *w) {
    if (!w) return;
    if (w->work) napi_delete_async_work(env, w->work);
    free(w->path);
    free(w->buf);
    free(w);
}

static void async_read_small_execute(napi_env env, void *data) {
    (void)env;
    AsyncReadSmallWork *w = (AsyncReadSmallWork *)data;
    int fd = open_readonly_noatime(w->path, O_NONBLOCK, NULL);
    if (fd < 0) {
        w->status = 2;
        w->err_no = errno;
        return;
    }
    struct stat st;
    if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size <= 0 || (size_t)st.st_size >= w->max_bytes) {
        close(fd);
        w->status = 1;
        return;
    }
    size_t size = (size_t)st.st_size;
    uint8_t *buf = (uint8_t *)malloc(size);
    if (!buf) {
        close(fd);
        w->status = 1;
        return;
    }
    size_t total = 0;
    while (total < size) {
        ssize_t n = read(fd, buf + total, size - total);
        if (n < 0) {
            if (errno == EINTR) continue;
            w->err_no = errno;
            free(buf);
            close(fd);
            w->status = 2;
            return;
        }
        if (n == 0) break;
        total += (size_t)n;
    }
    close(fd);
    w->buf = buf;
    w->file_size = total;
    w->status = 0;

    if (w->head_limit_bytes > 0 && total > w->head_limit_bytes && !looks_like_image_header(buf, total)) {
        w->total_newlines = count_lf_fast(buf, total);
        w->ends_with_newline = total > 0 && buf[total - 1] == '\n';
        const uint8_t *nl = (const uint8_t *)memchr(buf, '\n', total);
        w->first_line_bytes = nl ? (size_t)(nl - buf) : total;
        size_t head_len = w->head_limit_bytes + 16;
        if (head_len > total) head_len = total;
        while (head_len < total && (buf[head_len] & 0xC0u) == 0x80u) head_len++;
        w->copy_len = head_len;
        w->truncated_to_head = true;
    } else {
        w->copy_len = total;
        w->truncated_to_head = false;
    }
}

static void async_read_small_complete(napi_env env, napi_status status, void *data) {
    AsyncReadSmallWork *w = (AsyncReadSmallWork *)data;
    napi_value obj = NULL;
    if (status == napi_ok && napi_create_object(env, &obj) == napi_ok) {
        if (w->status == 0) {
            napi_value st_v = NULL, ab = NULL, ta = NULL, sz_v = NULL, nl_v = NULL, fl_v = NULL, tr_v = NULL, ewn_v = NULL;
            void *ab_data = NULL;
            if (napi_create_string_utf8(env, "ok", 2, &st_v) == napi_ok &&
                napi_create_arraybuffer(env, w->copy_len, &ab_data, &ab) == napi_ok &&
                napi_create_typedarray(env, napi_uint8_array, w->copy_len, ab, 0, &ta) == napi_ok &&
                napi_create_double(env, (double)w->file_size, &sz_v) == napi_ok &&
                napi_create_double(env, (double)w->total_newlines, &nl_v) == napi_ok &&
                napi_create_double(env, (double)w->first_line_bytes, &fl_v) == napi_ok &&
                napi_get_boolean(env, w->truncated_to_head, &tr_v) == napi_ok &&
                napi_get_boolean(env, w->ends_with_newline, &ewn_v) == napi_ok) {
                if (w->copy_len > 0 && w->buf) memcpy(ab_data, w->buf, w->copy_len);
                napi_set_named_property(env, obj, "status", st_v);
                napi_set_named_property(env, obj, "data", ta);
                napi_set_named_property(env, obj, "size", sz_v);
                napi_set_named_property(env, obj, "totalNewlines", nl_v);
                napi_set_named_property(env, obj, "firstLineBytes", fl_v);
                napi_set_named_property(env, obj, "truncatedToHead", tr_v);
                napi_set_named_property(env, obj, "endsWithNewline", ewn_v);
            } else {
                napi_get_null(env, &obj);
            }
        } else if (w->status == 2) {
            napi_value st_v = NULL, code_v = NULL, msg_v = NULL;
            if (napi_create_string_utf8(env, "error", 5, &st_v) == napi_ok &&
                napi_create_string_utf8(env, errno_to_code(w->err_no), NAPI_AUTO_LENGTH, &code_v) == napi_ok &&
                napi_create_string_utf8(env, strerror(w->err_no), NAPI_AUTO_LENGTH, &msg_v) == napi_ok) {
                napi_set_named_property(env, obj, "status", st_v);
                napi_set_named_property(env, obj, "code", code_v);
                napi_set_named_property(env, obj, "message", msg_v);
            } else {
                napi_get_null(env, &obj);
            }
        } else {
            napi_value st_v = NULL;
            if (napi_create_string_utf8(env, "fallback", 8, &st_v) == napi_ok) {
                napi_set_named_property(env, obj, "status", st_v);
            } else {
                napi_get_null(env, &obj);
            }
        }
    } else {
        napi_get_null(env, &obj);
    }
    napi_resolve_deferred(env, w->deferred, obj);
    async_read_small_free(env, w);
}

static napi_value read_file_small_async(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3];
    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 2) {
        napi_throw_type_error(env, NULL, "readFileSmallAsync expects (path, maxBytes, headLimitBytes?)");
        return NULL;
    }
    napi_deferred deferred = NULL;
    napi_value promise = NULL;
    if (napi_create_promise(env, &deferred, &promise) != napi_ok) return NULL;

    size_t path_len = 0;
    double max_bytes_d = 0, head_limit_d = 0;
    if (napi_get_value_string_utf8(env, argv[0], NULL, 0, &path_len) != napi_ok ||
        napi_get_value_double(env, argv[1], &max_bytes_d) != napi_ok ||
        !(max_bytes_d > 0.0) || !isfinite(max_bytes_d)) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }
    if (argc >= 3) {
        (void)napi_get_value_double(env, argv[2], &head_limit_d);
    }

    AsyncReadSmallWork *w = (AsyncReadSmallWork *)calloc(1, sizeof(AsyncReadSmallWork));
    if (!w) {
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }
    const double max_small_bytes = 256.0 * 1024.0 * 1024.0;
    w->deferred = deferred;
    w->max_bytes = (size_t)(max_bytes_d > max_small_bytes ? max_small_bytes : max_bytes_d);
    w->head_limit_bytes = (head_limit_d > 0.0 && isfinite(head_limit_d))
        ? (size_t)(head_limit_d > max_small_bytes ? max_small_bytes : head_limit_d)
        : 0;
    w->path = (char *)malloc(path_len + 1);
    size_t copied = 0;
    napi_value resource_name = NULL;
    if (!w->path ||
        napi_get_value_string_utf8(env, argv[0], w->path, path_len + 1, &copied) != napi_ok ||
        napi_create_string_utf8(env, "pi_read_file_small_async", NAPI_AUTO_LENGTH, &resource_name) != napi_ok ||
        napi_create_async_work(env, NULL, resource_name, async_read_small_execute, async_read_small_complete, w, &w->work) != napi_ok ||
        napi_queue_async_work(env, w->work) != napi_ok) {
        async_read_small_free(env, w);
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_resolve_deferred(env, deferred, null_val);
        return promise;
    }
    return promise;
}

static napi_value clear_file_cache(napi_env env, napi_callback_info info) {
    (void)info;
    fcache_clear_all();
    napi_value undef;
    if (napi_get_undefined(env, &undef) != napi_ok) return NULL;
    return undef;
}

#endif

static napi_value trim_memory(napi_env env, napi_callback_info info) {
    (void)info;
    bool trimmed = false;
#if defined(__linux__) && defined(__GLIBC__)
    trimmed = malloc_trim(0) != 0;
#elif defined(__APPLE__)
    malloc_zone_pressure_relief(NULL, 0);
    trimmed = true;
#endif
    napi_value res;
    if (napi_get_boolean(env, trimmed, &res) != napi_ok) return NULL;
    return res;
}

static void init_simd_dispatch(void) {
#ifdef PIBOLT_X86_DISPATCH
#ifdef _WIN32
    int leaf0[4] = {0};
    int leaf1[4] = {0};
    __cpuid(leaf0, 0);
    if (leaf0[0] >= 1) {
        __cpuid(leaf1, 1);
        bool has_popcnt = (leaf1[2] & (1 << 23)) != 0;
        bool has_osxsave = (leaf1[2] & (1 << 27)) != 0;
        bool has_avx = (leaf1[2] & (1 << 28)) != 0;
        bool os_avx = false;
        bool os_avx512 = false;
        if (has_osxsave) {
            unsigned __int64 xcr0 = _xgetbv(0);
            os_avx = (xcr0 & 0x6u) == 0x6u;
            os_avx512 = (xcr0 & 0xE6u) == 0xE6u;
        }
        if (leaf0[0] >= 7) {
            int leaf7[4] = {0};
            __cpuidex(leaf7, 7, 0);
            bool has_bmi1 = (leaf7[1] & (1 << 3)) != 0;
            bool has_avx2 = (leaf7[1] & (1 << 5)) != 0;
            bool has_bmi2 = (leaf7[1] & (1 << 8)) != 0;
            g_has_avx2 = has_popcnt && os_avx && has_avx && has_avx2 && has_bmi1 && has_bmi2;
#ifdef PIBOLT_HAVE_AVX512BW
            bool has_avx512f = (leaf7[1] & (1 << 16)) != 0;
            bool has_avx512bw = (leaf7[1] & (1 << 30)) != 0;
            g_has_avx512bw = g_has_avx2 && os_avx512 && has_avx512f && has_avx512bw;
#else
            (void)os_avx512;
#endif
        }
    }
#else
    __builtin_cpu_init();
    bool has_bitops = __builtin_cpu_supports("popcnt") && __builtin_cpu_supports("bmi") && __builtin_cpu_supports("bmi2");
    g_has_avx2 = __builtin_cpu_supports("avx2") && has_bitops;
#ifdef PIBOLT_HAVE_AVX512BW
    g_has_avx512bw = g_has_avx2 && __builtin_cpu_supports("avx512f") && __builtin_cpu_supports("avx512bw");
#endif
#endif
#ifdef PIBOLT_HAVE_AVX512BW
    if (g_has_avx512bw) {
        g_count_lf_fn = count_lf_avx512bw;
        g_string_body_scan_fn = string_body_scan_avx512bw;
#ifndef _WIN32
        g_find_exact_fn = find_exact_avx512bw;
        g_find_icase_fn = find_icase_avx512bw;
#endif
        g_simd_level = "avx512bw";
    } else
#endif
    if (g_has_avx2) {
        g_count_lf_fn = count_lf_avx2;
        g_string_body_scan_fn = string_body_scan_avx2;
#ifndef _WIN32
        g_find_exact_fn = find_exact_avx2;
        g_find_icase_fn = find_icase_avx2;
#endif
        g_simd_level = "avx2";
    } else {
        g_count_lf_fn = count_lf_sse2;
        g_string_body_scan_fn = string_body_scan_sse2;
#ifndef _WIN32
        g_find_exact_fn = find_exact_sse2;
        g_find_icase_fn = find_icase_sse2;
#endif
        g_simd_level = "sse2";
    }
#endif
}

#ifdef _WIN32
static INIT_ONCE g_init_once = INIT_ONCE_STATIC_INIT;
static bool g_win_napi_ok = false;

static BOOL CALLBACK win_init_once_cb(PINIT_ONCE once, PVOID param, PVOID *ctx) {
    (void)once; (void)param; (void)ctx;
    g_win_napi_ok = init_win_napi();
    init_simd_dispatch();
    return TRUE;
}
#else
static pthread_once_t g_init_once = PTHREAD_ONCE_INIT;

static void posix_init_once_cb(void) {
    init_simd_dispatch();
#if defined(__linux__) && defined(__GLIBC__)
    // Cap glibc thread arenas for our native worker pool inside pi only (without polluting child process environ).
    (void)mallopt(M_ARENA_MAX, 4);
#endif
}
#endif

static napi_value init_module(napi_env env, napi_value exports) {
    (void)exports;
#ifndef _WIN32
    pthread_once(&g_init_once, posix_init_once_cb);
#endif
    napi_value fn, scan, trim_fn, simd_str, max_multi_val;
    if (napi_create_function(env, "countLineFeeds", NAPI_AUTO_LENGTH, count_line_feeds, NULL, &fn) != napi_ok)
        return NULL;
    if (napi_create_function(env, "jsonStringBodyEnd", NAPI_AUTO_LENGTH, json_string_body_end, NULL, &scan) != napi_ok ||
        napi_set_named_property(env, fn, "jsonStringBodyEnd", scan) != napi_ok) return NULL;
    if (napi_create_function(env, "trimMemory", NAPI_AUTO_LENGTH, trim_memory, NULL, &trim_fn) != napi_ok ||
        napi_set_named_property(env, fn, "trimMemory", trim_fn) != napi_ok) return NULL;
    if (napi_create_string_utf8(env, g_simd_level, NAPI_AUTO_LENGTH, &simd_str) != napi_ok ||
        napi_set_named_property(env, fn, "simdLevel", simd_str) != napi_ok) return NULL;
#ifndef _WIN32
    if (napi_create_uint32(env, MAX_MULTI_QUERIES, &max_multi_val) != napi_ok ||
        napi_set_named_property(env, fn, "maxMultiQueries", max_multi_val) != napi_ok) return NULL;
    napi_value filter, stamps, readdirs, readdirs_packed, filter_async, filter_multi_async, stamps_async, readdirs_packed_async;
    napi_value grep_fn, grep_async_fn, readdir_ls_fn, read_small_async_fn, clear_cache_fn;
    if (napi_create_function(env, "filterFiles", NAPI_AUTO_LENGTH, filter_files, NULL, &filter) != napi_ok ||
        napi_set_named_property(env, fn, "filterFiles", filter) != napi_ok) return NULL;
    if (napi_create_function(env, "checkFolderStamps", NAPI_AUTO_LENGTH, check_folder_stamps, NULL, &stamps) != napi_ok ||
        napi_set_named_property(env, fn, "checkFolderStamps", stamps) != napi_ok) return NULL;
    if (napi_create_function(env, "readDirsBatch", NAPI_AUTO_LENGTH, read_dirs_batch, NULL, &readdirs) != napi_ok ||
        napi_set_named_property(env, fn, "readDirsBatch", readdirs) != napi_ok) return NULL;
    if (napi_create_function(env, "readDirsBatchPacked", NAPI_AUTO_LENGTH, read_dirs_batch_packed, NULL, &readdirs_packed) != napi_ok ||
        napi_set_named_property(env, fn, "readDirsBatchPacked", readdirs_packed) != napi_ok) return NULL;
    if (napi_create_function(env, "filterFilesAsync", NAPI_AUTO_LENGTH, filter_files_async, NULL, &filter_async) != napi_ok ||
        napi_set_named_property(env, fn, "filterFilesAsync", filter_async) != napi_ok) return NULL;
    if (napi_create_function(env, "filterFilesMultiAsync", NAPI_AUTO_LENGTH, filter_files_multi_async, NULL, &filter_multi_async) != napi_ok ||
        napi_set_named_property(env, fn, "filterFilesMultiAsync", filter_multi_async) != napi_ok) return NULL;
    if (napi_create_function(env, "checkFolderStampsAsync", NAPI_AUTO_LENGTH, check_folder_stamps_async, NULL, &stamps_async) != napi_ok ||
        napi_set_named_property(env, fn, "checkFolderStampsAsync", stamps_async) != napi_ok) return NULL;
    if (napi_create_function(env, "readDirsBatchPackedAsync", NAPI_AUTO_LENGTH, read_dirs_batch_packed_async, NULL, &readdirs_packed_async) != napi_ok ||
        napi_set_named_property(env, fn, "readDirsBatchPackedAsync", readdirs_packed_async) != napi_ok) return NULL;
    if (napi_create_function(env, "grepFiles", NAPI_AUTO_LENGTH, grep_files, NULL, &grep_fn) != napi_ok ||
        napi_set_named_property(env, fn, "grepFiles", grep_fn) != napi_ok) return NULL;
    if (napi_create_function(env, "grepFilesAsync", NAPI_AUTO_LENGTH, grep_files_async, NULL, &grep_async_fn) != napi_ok ||
        napi_set_named_property(env, fn, "grepFilesAsync", grep_async_fn) != napi_ok) return NULL;
    if (napi_create_function(env, "readDirLs", NAPI_AUTO_LENGTH, read_dir_ls, NULL, &readdir_ls_fn) != napi_ok ||
        napi_set_named_property(env, fn, "readDirLs", readdir_ls_fn) != napi_ok) return NULL;
    if (napi_create_function(env, "readFileSmallAsync", NAPI_AUTO_LENGTH, read_file_small_async, NULL, &read_small_async_fn) != napi_ok ||
        napi_set_named_property(env, fn, "readFileSmallAsync", read_small_async_fn) != napi_ok) return NULL;
    if (napi_create_function(env, "clearFileCache", NAPI_AUTO_LENGTH, clear_file_cache, NULL, &clear_cache_fn) != napi_ok ||
        napi_set_named_property(env, fn, "clearFileCache", clear_cache_fn) != napi_ok) return NULL;
#else
    (void)max_multi_val;
#endif
    return fn;
}

#ifdef _WIN32
BOOL WINAPI _DllMainCRTStartup(HINSTANCE instance, DWORD reason, LPVOID reserved) {
    (void)instance;
    (void)reason;
    (void)reserved;
    return TRUE;
}

__declspec(dllexport) napi_value __cdecl napi_register_module_v1(napi_env env, napi_value exports) {
    InitOnceExecuteOnce(&g_init_once, win_init_once_cb, NULL, NULL);
    if (!g_win_napi_ok) return NULL;
    return init_module(env, exports);
}
#else
NAPI_MODULE_INIT() {
    return init_module(env, exports);
}
#endif
