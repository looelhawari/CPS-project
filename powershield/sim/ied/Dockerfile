# PowerShield OT — simulated IEC 61850 IED base image
#
# Builds libIEC61850 (MZ Automation) + its C examples + the upstream SWIG
# Python bindings (pyiec61850) in a Debian-slim image.
#
# LICENCE NOTE: libIEC61850 is GPLv3 (or commercial from MZ Automation).
# This image is for INTERNAL RESEARCH / SIMULATION USE ONLY. Anything linking
# against libiec61850 (including the SWIG bindings and any Python that imports
# them) inherits GPLv3 obligations if ever distributed.
#
# This produces an "IEC 61850-based simulation" image. It is NOT conformance
# tested and must never be described as IEC 61850 conformant.

# ---------------------------------------------------------------- build stage
ARG DEBIAN_TAG=bookworm-slim
FROM debian:${DEBIAN_TAG} AS build

# Pinned upstream git tag. v1.6.2.1 was the latest release tag at 2026-12-08.
ARG LIBIEC61850_TAG=v1.6.2.1

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      build-essential cmake git swig python3-dev ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /src
RUN git clone --depth 1 --branch "${LIBIEC61850_TAG}" \
      https://github.com/mz-automation/libiec61850.git . \
 && git rev-parse HEAD > /src/LIBIEC61850_COMMIT

# UPSTREAM BUG WORKAROUND (verified on v1.6.2.1, 2026-12-08).
# goose_publisher.h / goose_receiver.h declare GoosePublisher_createRemote and
# GooseReceiver_createRemote unconditionally, but r_session/*.c is only
# compiled when WITH_MBEDTLS is set, and third_party/mbedtls ships as a README
# only. SWIG therefore wraps two symbols that libiec61850.so never exports and
# `import pyiec61850` dies with:
#     ImportError: _pyiec61850.so: undefined symbol: GoosePublisher_createRemote
# We only need L2 GOOSE, not R-GOOSE, so tell SWIG to skip them.
RUN sed -i '/^%module/a %ignore GoosePublisher_createRemote;\n%ignore GooseReceiver_createRemote;' \
      pyiec61850/iec61850.i \
 && grep -c '%ignore Goose.*_createRemote' pyiec61850/iec61850.i

RUN cmake -S . -B build \
      -DCMAKE_BUILD_TYPE=Release \
      -DBUILD_EXAMPLES=ON \
      -DBUILD_PYTHON_BINDINGS=ON \
      -DCMAKE_INSTALL_PREFIX=/usr/local \
 && cmake --build build -j"$(nproc)" \
 && cmake --install build

# Collect the example binaries into one flat directory.
RUN mkdir -p /opt/iec61850/bin \
 && find build/examples -maxdepth 3 -type f -perm -u+x \
      ! -name '*.cmake' ! -name '*.c' -exec cp -n {} /opt/iec61850/bin/ \; \
 && ls -1 /opt/iec61850/bin | sort > /opt/iec61850/EXAMPLES.txt

# The SWIG module. Copied explicitly rather than trusting the CMake install
# path, because Debian's sysconfig platlib is not on the default sys.path.
RUN mkdir -p /opt/iec61850/python \
 && cp build/pyiec61850/pyiec61850.py build/pyiec61850/_pyiec61850*.so \
       /opt/iec61850/python/

# -------------------------------------------------------------- runtime stage
FROM debian:${DEBIAN_TAG} AS runtime

# python3 = bindings; iproute2 + tcpdump = L2/GOOSE diagnostics in-container.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      python3 libstdc++6 iproute2 tcpdump \
 && rm -rf /var/lib/apt/lists/*

COPY --from=build /usr/local/lib/libiec61850* /usr/local/lib/
COPY --from=build /usr/local/include/libiec61850 /usr/local/include/libiec61850
COPY --from=build /opt/iec61850 /opt/iec61850
COPY --from=build /src/LIBIEC61850_COMMIT /opt/iec61850/LIBIEC61850_COMMIT

RUN ldconfig

ENV PATH="/opt/iec61850/bin:${PATH}" \
    PYTHONPATH="/opt/iec61850/python" \
    PYTHONUNBUFFERED=1

WORKDIR /app
COPY ied/ /app/ied/

CMD ["python3", "-c", "import pyiec61850; print('pyiec61850 import OK')"]
