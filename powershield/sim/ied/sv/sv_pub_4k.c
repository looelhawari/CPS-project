/*
 * PowerShield OT spike — IEC 61850-9-2LE style Sampled Values publisher at a
 * configurable rate, for CPU-cost measurement only.
 *
 * The stock libIEC61850 sv_publisher example runs at 20 Hz; it tells us
 * nothing about the cost of a real 4000 Hz stream. This one publishes one
 * ASDU with the 9-2LE payload shape (4 currents + 4 voltages as INT32 +
 * quality, plus a timestamp) on an absolute-deadline clock_nanosleep loop,
 * and reports achieved rate and jitter so we can tell "CPU-expensive" from
 * "cannot keep up".
 *
 * Build:  gcc -O2 sv_pub_4k.c -o sv_pub_4k -liec61850 -lpthread
 * Usage:  sv_pub_4k <iface> <hz> <seconds>
 *
 * Licence note: links libiec61850 -> GPLv3. Internal research use only.
 */
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <time.h>

#include "iec61850_common.h"
#include "sv_publisher.h"

#define N_CH 8

static inline uint64_t
mono_ns(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t) ts.tv_sec * 1000000000ULL + (uint64_t) ts.tv_nsec;
}

int
main(int argc, char** argv)
{
    const char* iface = (argc > 1) ? argv[1] : "eth0";
    long hz = (argc > 2) ? atol(argv[2]) : 4000;
    long secs = (argc > 3) ? atol(argv[3]) : 20;

    if (hz <= 0 || hz > 100000) {
        fprintf(stderr, "bad rate %ld\n", hz);
        return 2;
    }

    printf("SV publisher: iface=%s rate=%ld Hz duration=%lds payload=9-2LE-like "
           "(%d INT32 + quality + timestamp)\n", iface, hz, secs, N_CH);
    fflush(stdout);

    SVPublisher pub = SVPublisher_create(NULL, iface);
    if (pub == NULL) {
        fprintf(stderr, "FAIL: SVPublisher_create failed on '%s' "
                        "(CAP_NET_RAW missing, or no such interface)\n", iface);
        return 1;
    }

    SVPublisher_ASDU asdu = SVPublisher_addASDU(pub, "PSHLD_MU01", NULL, 1);
    int ch[N_CH];
    int q[N_CH];
    for (int i = 0; i < N_CH; i++) {
        ch[i] = SVPublisher_ASDU_addINT32(asdu);
        q[i] = SVPublisher_ASDU_addQuality(asdu);
    }
    int ts_idx = SVPublisher_ASDU_addTimestamp(asdu);
    SVPublisher_ASDU_setSmpCntWrap(asdu, (uint16_t) hz);
    SVPublisher_setupComplete(pub);

    const uint64_t period_ns = 1000000000ULL / (uint64_t) hz;
    const uint64_t total = (uint64_t) hz * (uint64_t) secs;

    struct timespec next;
    clock_gettime(CLOCK_MONOTONIC, &next);
    uint64_t t0 = mono_ns();

    uint64_t late_1x = 0, late_10x = 0, max_late_ns = 0;
    long double sum_late = 0.0L;

    /* a 50 Hz sine at <hz> samples/s, scaled like 9-2LE (1 mA / 10 mV LSB) */
    for (uint64_t n = 0; n < total; n++) {
        double ph = 2.0 * 3.14159265358979 * 50.0 * (double) n / (double) hz;
        int32_t ia = (int32_t) (1000.0 * 500.0 * __builtin_sin(ph));
        for (int i = 0; i < N_CH; i++) {
            SVPublisher_ASDU_setINT32(asdu, ch[i], ia + i);
            SVPublisher_ASDU_setQuality(asdu, q[i], QUALITY_VALIDITY_GOOD);
        }
        Timestamp sv_ts;
        Timestamp_clearFlags(&sv_ts);
        Timestamp_setTimeInMilliseconds(&sv_ts, Hal_getTimeInMs());
        SVPublisher_ASDU_setTimestamp(asdu, ts_idx, sv_ts);
        SVPublisher_ASDU_increaseSmpCnt(asdu);
        SVPublisher_publish(pub);

        next.tv_nsec += (long) period_ns;
        while (next.tv_nsec >= 1000000000L) {
            next.tv_nsec -= 1000000000L;
            next.tv_sec += 1;
        }
        uint64_t before = mono_ns();
        clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &next, NULL);
        uint64_t after = mono_ns();
        uint64_t target = (uint64_t) next.tv_sec * 1000000000ULL + (uint64_t) next.tv_nsec;
        if (after > target) {
            uint64_t late = after - target;
            sum_late += (long double) late;
            if (late > period_ns) late_1x++;
            if (late > 10 * period_ns) late_10x++;
            if (late > max_late_ns) max_late_ns = late;
        }
        (void) before;
    }

    uint64_t elapsed = mono_ns() - t0;
    double el_s = (double) elapsed / 1e9;
    printf("---- SV publisher result ----\n");
    printf("frames_sent        : %llu\n", (unsigned long long) total);
    printf("elapsed_s          : %.3f\n", el_s);
    printf("achieved_rate_hz   : %.1f  (target %ld)\n", (double) total / el_s, hz);
    printf("mean_lateness_us   : %.1f\n", (double) (sum_late / (long double) total) / 1000.0);
    printf("max_lateness_us    : %.1f\n", (double) max_late_ns / 1000.0);
    printf("frames_late_gt_1T  : %llu (%.2f%%)\n", (unsigned long long) late_1x,
           100.0 * (double) late_1x / (double) total);
    printf("frames_late_gt_10T : %llu (%.2f%%)\n", (unsigned long long) late_10x,
           100.0 * (double) late_10x / (double) total);
    fflush(stdout);

    SVPublisher_destroy(pub);
    return 0;
}
