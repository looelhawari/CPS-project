# PowerShield OT spike — SV (Sampled Values) CPU benchmark image.
#
# Separate from the main IED image because Sampled Values are NOT exposed by
# the upstream SWIG Python bindings (pyiec61850/iec61850.i includes
# goose_publisher.h and goose_subscriber.h but never sv_publisher.h /
# sv_subscriber.h), so any SV work has to be C.
#
# Build the compiler stage of the main Dockerfile first:
#   docker build --target build -t powershield/ied-build:1.6.2.1 .
#   docker build -f Dockerfile.sv -t powershield/ied-sv:1.6.2.1 .
FROM powershield/ied-build:1.6.2.1 AS svbuild

COPY sv/sv_pub_4k.c /tmp/sv_pub_4k.c
RUN gcc -O2 -o /usr/local/bin/sv_pub_4k /tmp/sv_pub_4k.c \
      -I/usr/local/include/libiec61850 \
      -liec61850 -lpthread -lm \
 && test -x /usr/local/bin/sv_pub_4k

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends iproute2 tcpdump procps \
 && rm -rf /var/lib/apt/lists/*
COPY --from=svbuild /usr/local/lib/libiec61850* /usr/local/lib/
COPY --from=svbuild /usr/local/bin/sv_pub_4k /usr/local/bin/sv_pub_4k
COPY --from=svbuild /opt/iec61850/bin/sv_subscriber_example /usr/local/bin/sv_subscriber_example
RUN ldconfig
CMD ["sv_pub_4k", "eth0", "4000", "20"]
