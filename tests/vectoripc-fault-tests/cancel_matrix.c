/*
 * Dual-variant cancel/settle classification matrix.
 *
 * Compiled twice by run-fault-matrix.ps1: once against a hash-pinned copy of
 * the canonical (pinned vendor) Windows transport and once against the
 * staged 0.1.4 candidate. The same four fault injections are applied through
 * TU-local CancelIoEx / GetOverlappedResult shims; there are no production
 * hooks and no edits to either source tree.
 *
 * Purpose (Wave 9): reconcile the pinned-transport evidence with the
 * candidate, and cover the truly-pending cancellation leg that only the
 * candidate's overlapped readiness wait has (withheld cancel => settle never
 * signals => read_pending stays kernel-owned => destruction must quarantine,
 * not free).
 *
 * Expected classification (asserted exactly):
 *
 *   injection            canonical receive     candidate receive      candidate wait
 *   withheld cancel      CANCEL_STUCK/CANCEL   CANCEL_STUCK/CANCEL    CANCEL_STUCK/CANCEL
 *   late BROKEN_PIPE     TIMEOUT/READ_HEADER   PEER_CLOSED/READ_HEADER PEER_CLOSED/WAIT_READABLE
 *   late ACCESS_DENIED   TIMEOUT/READ_HEADER   ACCESS_DENIED/READ_HEADER ACCESS_DENIED/WAIT_READABLE
 *   settled NOT_FOUND    TIMEOUT/READ_HEADER   TIMEOUT/READ_HEADER    TIMEOUT/WAIT_READABLE (reusable)
 *   idle, no injection   TIMEOUT (open)        TIMEOUT (open)         TIMEOUT (open)
 *
 * Every framing case is fail-closed (channel poisoned) in both variants; the
 * candidate additionally propagates the terminal completion class instead of
 * reporting a bare TIMEOUT. Only the candidate's wait path may return a
 * reusable TIMEOUT after a settled cancellation, and only when the settle
 * completed with OPERATION_ABORTED or a race-won byte was retained.
 */

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>

#include "vectoripc/vipc.h"

#include <stdio.h>
#include <stdint.h>
#include <string.h>

#ifndef WINPIPE_SOURCE
#error "WINPIPE_SOURCE must name the staged transport implementation"
#endif

enum {
    INJECT_NONE = 0,
    INJECT_WITHHELD = 1,
    INJECT_LATE_BROKEN = 2,
    INJECT_LATE_ACCESS = 3,
    INJECT_NOT_FOUND = 4
};

static volatile LONG g_inject_mode;
static volatile LONG g_injections;
static volatile LONG g_completion_override;

static BOOL WINAPI intercept_cancel_io_ex(HANDLE pipe, LPOVERLAPPED pending) {
    LONG mode = InterlockedExchange(&g_inject_mode, INJECT_NONE);
    if (mode == INJECT_NONE) {
        return CancelIoEx(pipe, pending);
    }
    (void)InterlockedIncrement(&g_injections);
    if (mode == INJECT_WITHHELD) {
        /* Never cancel: the settle window must expire with the request still
         * kernel-owned, which is the truly-pending condition under test. */
        SetLastError(ERROR_ACCESS_DENIED);
        return FALSE;
    }
    if (mode == INJECT_NOT_FOUND) {
        (void)CancelIoEx(pipe, pending);
        SetLastError(ERROR_NOT_FOUND);
        return FALSE;
    }
    (void)CancelIoEx(pipe, pending);
    (void)InterlockedExchange(&g_completion_override,
        mode == INJECT_LATE_BROKEN ? (LONG)ERROR_BROKEN_PIPE
                                   : (LONG)ERROR_ACCESS_DENIED);
    return TRUE;
}

static BOOL WINAPI intercept_get_overlapped_result(
    HANDLE pipe,
    LPOVERLAPPED pending,
    LPDWORD done,
    BOOL wait) {
    BOOL ok = GetOverlappedResult(pipe, pending, done, wait);
    LONG pending_override = InterlockedExchange(&g_completion_override, 0);
    if (pending_override != 0) {
        SetLastError((DWORD)pending_override);
        return FALSE;
    }
    return ok;
}

#define CancelIoEx intercept_cancel_io_ex
#define GetOverlappedResult intercept_get_overlapped_result
#include WINPIPE_SOURCE
#undef GetOverlappedResult
#undef CancelIoEx

#if defined(VARIANT_CANDIDATE)
#define VARIANT_NAME "candidate-0.1.4"
#define RECV_LATE_BROKEN_STATUS VIPC_ERR_PEER_CLOSED
#define RECV_LATE_ACCESS_STATUS VIPC_ERR_ACCESS_DENIED
#else
#define VARIANT_NAME "canonical-pinned"
#define RECV_LATE_BROKEN_STATUS VIPC_ERR_TIMEOUT
#define RECV_LATE_ACCESS_STATUS VIPC_ERR_TIMEOUT
#endif

static int failures;

#define VERIFY(condition, text) do { \
    if (!(condition)) { \
        fprintf(stderr, "FAIL [%s]: %s (line %d)\n", VARIANT_NAME, (text), __LINE__); \
        ++failures; \
    } \
} while (0)

typedef struct test_pair {
    vipc_server *server;
    vipc_channel *accepted;
    vipc_channel *client;
    HANDLE accept_thread;
    char endpoint[96];
    vipc_status accept_status;
} test_pair;

static DWORD WINAPI accept_once(LPVOID context) {
    test_pair *pair = (test_pair *)context;
    vipc_error error;
    pair->accept_status = vipc_server_accept(
        pair->server, 5000u, &pair->accepted, &error);
    return pair->accept_status == VIPC_OK ? 0u : 1u;
}

static int pair_start(test_pair *pair, uint32_t sequence) {
    vipc_error error;
    vipc_status status;
    DWORD ignored = 0u;

    memset(pair, 0, sizeof(*pair));
    (void)sprintf_s(pair->endpoint, sizeof(pair->endpoint), "faultmatrix-%lu-%lu",
        (unsigned long)GetCurrentProcessId(), (unsigned long)sequence);
    status = vipc_server_create(pair->endpoint, &pair->server, &error);
    if (status != VIPC_OK) return 0;
    pair->accept_thread = CreateThread(NULL, 0, accept_once, pair, 0, &ignored);
    if (!pair->accept_thread) return 0;
    status = vipc_client_connect(pair->endpoint, 5000u, &pair->client, &error);
    if (status != VIPC_OK) return 0;
    if (WaitForSingleObject(pair->accept_thread, 5000u) != WAIT_OBJECT_0) {
        return 0;
    }
    return pair->accepted != NULL && pair->accept_status == VIPC_OK;
}

static void pair_stop(test_pair *pair) {
    if (pair->client) vipc_channel_destroy(pair->client);
    if (pair->accepted) vipc_channel_destroy(pair->accepted);
    if (pair->server) vipc_server_destroy(pair->server);
    if (pair->accept_thread) (void)CloseHandle(pair->accept_thread);
    memset(pair, 0, sizeof(*pair));
}

static DWORD handle_count(void) {
    DWORD count = 0u;
    (void)GetProcessHandleCount(GetCurrentProcess(), &count);
    return count;
}

static void expect_not_connected(vipc_channel *channel, const char *label) {
    vipc_message message;
    vipc_error error;
    uint8_t byte = 0u;
    uint32_t size = 0u;
    vipc_status status;

    status = vipc_channel_receive(
        channel, &message, &byte, 1u, &size, 1u, &error);
    VERIFY(status == VIPC_ERR_NOT_CONNECTED, label);
    message.kind = VIPC_KIND_NOTIFY;
    message.flags = VIPC_FLAG_NONE;
    message.operation = VIPC_APP_OPERATION_MIN + 991u;
    message.correlation_id = UINT64_C(0x991);
    message.payload_size = 0u;
    status = vipc_channel_send(channel, &message, NULL, 1u, &error);
    VERIFY(status == VIPC_ERR_NOT_CONNECTED, label);
}

/*
 * Receive-leg round: the framed assembly path. Held-handle discipline: the
 * peer (accepted) channel stays open through every assertion.
 */
static LONG run_receive_round(
    uint32_t injection,
    vipc_status expected_status,
    uint32_t sequence,
    const char *label) {
    test_pair pair;
    vipc_error error;
    vipc_status status;
    vipc_message message;
    uint8_t payload[16];
    uint32_t payload_size = 0u;
    DWORD before;
    DWORD after;
    ULONGLONG started;
    ULONGLONG elapsed;
    LONG injections_before;

    before = handle_count();
    if (!pair_start(&pair, sequence)) {
        VERIFY(0, label);
        return 0;
    }

    injections_before = InterlockedCompareExchange(&g_injections, 0, 0);
    (void)InterlockedExchange(&g_inject_mode, (LONG)injection);
    status = vipc_channel_receive(pair.client, &message, payload,
        (uint32_t)sizeof(payload), &payload_size, 60u, &error);

    VERIFY(status == expected_status, label);
    VERIFY(error.phase == (injection == (uint32_t)INJECT_WITHHELD
            ? (vipc_phase)VIPC_PHASE_CANCEL
            : (vipc_phase)VIPC_PHASE_READ_HEADER), label);
    VERIFY(InterlockedCompareExchange(&g_injections, 0, 0) - injections_before == 1,
        label);
    VERIFY(vipc_channel_is_open(pair.client) == 0, label);
    VERIFY(payload_size == 0u, label);
    VERIFY(vipc_channel_is_open(pair.accepted) == 1, label);
    expect_not_connected(pair.client, label);

    started = GetTickCount64();
    vipc_channel_destroy(pair.client);
    pair.client = NULL;
    elapsed = GetTickCount64() - started;
    VERIFY(elapsed < 2000u, label);

    vipc_channel_destroy(pair.accepted);
    pair.accepted = NULL;
    vipc_server_destroy(pair.server);
    pair.server = NULL;
    if (pair.accept_thread) {
        (void)CloseHandle(pair.accept_thread);
        pair.accept_thread = NULL;
    }
    after = handle_count();
    VERIFY((LONG)after - (LONG)before >= -2L, label);
    return (LONG)after - (LONG)before;
}

#if defined(VARIANT_CANDIDATE)

/*
 * Wait-leg round: the candidate's overlapped readiness prefetch path. When
 * `deliver_after`, the peer sends an exact frame after a reusable TIMEOUT and
 * the same channel must receive it byte-for-byte (proves the cancellation did
 * not lose or duplicate a byte).
 */
static LONG run_wait_round(
    uint32_t injection,
    vipc_status expected_status,
    vipc_phase expected_phase,
    int expect_open,
    int deliver_after,
    uint32_t sequence,
    const char *label) {
    test_pair pair;
    vipc_error error;
    vipc_status status;
    vipc_message message;
    vipc_message received;
    uint8_t payload[16];
    uint32_t payload_size = 0u;
    DWORD before;
    DWORD after;
    ULONGLONG started;
    ULONGLONG elapsed;
    LONG injections_before;
    static const uint8_t reuse_payload[] = { 'r', 'e', 'u', 's', 'e', '!' };

    before = handle_count();
    if (!pair_start(&pair, sequence)) {
        VERIFY(0, label);
        return 0;
    }

    injections_before = InterlockedCompareExchange(&g_injections, 0, 0);
    (void)InterlockedExchange(&g_inject_mode, (LONG)injection);
    status = vipc_channel_wait_readable(pair.client, 1u, &error);

    VERIFY(status == expected_status, label);
    VERIFY(error.phase == expected_phase, label);
    VERIFY(InterlockedCompareExchange(&g_injections, 0, 0) - injections_before == 1,
        label);
    VERIFY(vipc_channel_is_open(pair.client) == (expect_open ? 1 : 0), label);
    VERIFY(vipc_channel_is_open(pair.accepted) == 1, label);

    if (deliver_after) {
        message.kind = VIPC_KIND_EVENT;
        message.flags = VIPC_FLAG_NONE;
        message.operation = VIPC_APP_OPERATION_MIN + 0x51u;
        message.correlation_id = UINT64_C(0x5151);
        message.payload_size = (uint32_t)sizeof(reuse_payload);
        VERIFY(vipc_channel_send(pair.accepted, &message, reuse_payload,
            1000u, &error) == VIPC_OK, label);
        status = vipc_channel_receive(pair.client, &received, payload,
            (uint32_t)sizeof(payload), &payload_size, 1000u, &error);
        VERIFY(status == VIPC_OK, label);
        VERIFY(payload_size == sizeof(reuse_payload)
            && memcmp(payload, reuse_payload, sizeof(reuse_payload)) == 0
            && received.correlation_id == UINT64_C(0x5151), label);
    }

    started = GetTickCount64();
    vipc_channel_destroy(pair.client);
    pair.client = NULL;
    elapsed = GetTickCount64() - started;
    VERIFY(elapsed < 2000u, label);

    vipc_channel_destroy(pair.accepted);
    pair.accepted = NULL;
    vipc_server_destroy(pair.server);
    pair.server = NULL;
    if (pair.accept_thread) {
        (void)CloseHandle(pair.accept_thread);
        pair.accept_thread = NULL;
    }
    after = handle_count();
    VERIFY((LONG)after - (LONG)before >= -2L, label);
    return (LONG)after - (LONG)before;
}

#endif /* VARIANT_CANDIDATE */

/*
 * Idle wait round (both variants): no injection armed. The pinned transport
 * never calls CancelIoEx in its polling wait (PeekNamedPipe + Sleep), while
 * the candidate performs a real cancel of its pending one-byte read. In both
 * cases the observable contract is a non-destructive TIMEOUT with the channel
 * still open and usable.
 */
static LONG run_idle_wait_round(uint32_t sequence, const char *label) {
    test_pair pair;
    vipc_error error;
    vipc_status status;
    LONG injections_before;
    LONG consumed;
    DWORD before;
    DWORD after;

    before = handle_count();
    if (!pair_start(&pair, sequence)) {
        VERIFY(0, label);
        return 0;
    }
    injections_before = InterlockedCompareExchange(&g_injections, 0, 0);
    status = vipc_channel_wait_readable(pair.client, 30u, &error);
    consumed = InterlockedCompareExchange(&g_injections, 0, 0) - injections_before;
    VERIFY(status == VIPC_ERR_TIMEOUT, label);
    VERIFY(error.phase == VIPC_PHASE_WAIT_READABLE, label);
    VERIFY(vipc_channel_is_open(pair.client) == 1, label);
#if !defined(VARIANT_CANDIDATE)
    /* The canonical wait path has no overlapped read: it must not consume a
     * cancel injection at all, proving the injection stays variant-scoped. */
    VERIFY(consumed == 0, label);
#else
    (void)consumed;
#endif

    vipc_channel_destroy(pair.client);
    pair.client = NULL;
    vipc_channel_destroy(pair.accepted);
    pair.accepted = NULL;
    vipc_server_destroy(pair.server);
    pair.server = NULL;
    if (pair.accept_thread) {
        (void)CloseHandle(pair.accept_thread);
        pair.accept_thread = NULL;
    }
    after = handle_count();
    return (LONG)after - (LONG)before;
}

/* Close/reconnect: after a faulted channel is destroyed, the same listener
 * must accept a fresh client and echo an exact frame. */
static void run_reconnect_round(uint32_t sequence, const char *label) {
    test_pair pair;
    vipc_error error;
    vipc_status status;
    vipc_message message;
    vipc_message received;
    uint8_t payload[16];
    uint32_t payload_size = 0u;
    static const uint8_t probe[] = { 'f', 'r', 'e', 's', 'h' };

    if (!pair_start(&pair, sequence)) {
        VERIFY(0, label);
        return;
    }
    (void)InterlockedExchange(&g_inject_mode, INJECT_WITHHELD);
    status = vipc_channel_receive(pair.client, &message, payload,
        (uint32_t)sizeof(payload), &payload_size, 60u, &error);
    VERIFY(status == VIPC_ERR_CANCEL_STUCK, label);
    vipc_channel_destroy(pair.client);
    pair.client = NULL;
    vipc_channel_destroy(pair.accepted);
    pair.accepted = NULL;

    /* Same listener, new client. */
    status = vipc_client_connect(pair.endpoint, 5000u, &pair.client, &error);
    VERIFY(status == VIPC_OK, label);
    if (status == VIPC_OK) {
        status = vipc_server_accept(pair.server, 5000u, &pair.accepted, &error);
        VERIFY(status == VIPC_OK, label);
    }
    if (pair.client && pair.accepted) {
        message.kind = VIPC_KIND_REQUEST;
        message.flags = VIPC_FLAG_NONE;
        message.operation = VIPC_APP_OPERATION_MIN + 0x52u;
        message.correlation_id = UINT64_C(0x5252);
        message.payload_size = (uint32_t)sizeof(probe);
        VERIFY(vipc_channel_send(pair.client, &message, probe, 1000u, &error)
            == VIPC_OK, label);
        VERIFY(vipc_channel_receive(pair.accepted, &received, payload,
            (uint32_t)sizeof(payload), &payload_size, 1000u, &error) == VIPC_OK,
            label);
        VERIFY(payload_size == sizeof(probe)
            && memcmp(payload, probe, sizeof(probe)) == 0
            && received.correlation_id == UINT64_C(0x5252), label);
    }
    pair_stop(&pair);
}

int main(void) {
    uint32_t sequence = 0u;
    uint32_t i;
    LONG cumulative;

    printf("variant: %s\n", VARIANT_NAME);

    /* Withheld cancel on the framed receive leg (parity with the Wave 8
     * canonical artifact): settle never signals, read_pending stays set. */
    cumulative = 0;
    for (i = 0u; i < 5u; ++i) {
        cumulative += run_receive_round(INJECT_WITHHELD, VIPC_ERR_CANCEL_STUCK,
            sequence++, "receive withheld cancel");
    }
    printf("  receive/withheld: 5 rounds, handle delta %ld\n", (long)cumulative);
    VERIFY(cumulative <= 10L, "withheld receive quarantine bound");

    /* Late terminal settlement on the framed leg. */
    cumulative = 0;
    for (i = 0u; i < 10u; ++i) {
        cumulative += run_receive_round(INJECT_LATE_BROKEN,
            RECV_LATE_BROKEN_STATUS, sequence++, "receive late broken");
    }
    printf("  receive/late-broken: 10 rounds, handle delta %ld\n", (long)cumulative);
    VERIFY(cumulative <= 4L, "late broken receive cleanup");

    cumulative = 0;
    for (i = 0u; i < 5u; ++i) {
        cumulative += run_receive_round(INJECT_LATE_ACCESS,
            RECV_LATE_ACCESS_STATUS, sequence++, "receive late access");
    }
    printf("  receive/late-access: 5 rounds, handle delta %ld\n", (long)cumulative);
    VERIFY(cumulative <= 4L, "late access receive cleanup");

    cumulative = 0;
    for (i = 0u; i < 5u; ++i) {
        cumulative += run_receive_round(INJECT_NOT_FOUND, VIPC_ERR_TIMEOUT,
            sequence++, "receive settled not-found");
    }
    printf("  receive/settled-not-found: 5 rounds, handle delta %ld\n", (long)cumulative);
    VERIFY(cumulative <= 4L, "settled not-found receive cleanup");

#if defined(VARIANT_CANDIDATE)
    /* Candidate wait leg: terminal classification propagation. */
    cumulative = 0;
    for (i = 0u; i < 10u; ++i) {
        cumulative += run_wait_round(INJECT_LATE_BROKEN, VIPC_ERR_PEER_CLOSED,
            VIPC_PHASE_WAIT_READABLE, 0, 0, sequence++, "wait late broken");
    }
    printf("  wait/late-broken: 10 rounds, handle delta %ld\n", (long)cumulative);
    VERIFY(cumulative <= 4L, "late broken wait cleanup");

    cumulative = 0;
    for (i = 0u; i < 5u; ++i) {
        cumulative += run_wait_round(INJECT_LATE_ACCESS, VIPC_ERR_ACCESS_DENIED,
            VIPC_PHASE_WAIT_READABLE, 0, 0, sequence++, "wait late access");
    }
    printf("  wait/late-access: 5 rounds, handle delta %ld\n", (long)cumulative);
    VERIFY(cumulative <= 4L, "late access wait cleanup");

    /* Truly-pending candidate coverage: withheld cancel leaves the one-byte
     * read kernel-owned; the wait must return CANCEL_STUCK and destruction
     * must not stall or crash while read_pending is still set. */
    cumulative = 0;
    for (i = 0u; i < 3u; ++i) {
        cumulative += run_wait_round(INJECT_WITHHELD, VIPC_ERR_CANCEL_STUCK,
            VIPC_PHASE_CANCEL, 0, 0, sequence++, "wait withheld pending");
    }
    printf("  wait/withheld-pending: 3 rounds, handle delta %ld\n", (long)cumulative);
    VERIFY(cumulative <= 6L, "truly-pending quarantine bound");

    /* Reusable TIMEOUT only after a settled cancellation, proven by receiving
     * an exact frame on the same channel afterwards. */
    cumulative = 0;
    for (i = 0u; i < 5u; ++i) {
        cumulative += run_wait_round(INJECT_NOT_FOUND, VIPC_ERR_TIMEOUT,
            VIPC_PHASE_WAIT_READABLE, 1, 1, sequence++, "wait settled not-found reusable");
    }
    printf("  wait/settled-not-found-reusable: 5 rounds, handle delta %ld\n", (long)cumulative);
    VERIFY(cumulative <= 4L, "settled not-found wait cleanup");
#endif

    run_idle_wait_round(sequence++, "idle wait no injection");
    run_idle_wait_round(sequence++, "idle wait no injection (repeat)");
    run_reconnect_round(sequence++, "reconnect after faulted channel");

    printf("fault matrix [%s]: %s (%ld injections)\n", VARIANT_NAME,
        failures ? "FAIL" : "PASS",
        (long)InterlockedCompareExchange(&g_injections, 0, 0));
    return failures ? 1 : 0;
}
