# Multi stage build of a one binary image. The final stage is scratch: the
# server is static (CGO off) and carries the packed client, so it needs no
# shell, no libc, no CA store and no files besides itself.
#
# The toolchain is pinned to the patch release the tree is built and tested
# with; go.mod asks for 1.27.0 and this is the 1.27.x the image ships.
ARG GO_VERSION=1.27.4
# The node the client bundle is made with. A build tool only: nothing from that
# stage reaches the image but the files under static/ and packed/.
ARG NODE_VERSION=22
# x86-64 baseline by default. --build-arg GOAMD64=v4 emits an image that needs
# AVX-512 (x86-64-v4), which is a different tag, never a replacement.
ARG GOAMD64=v1

# Modules are their own layer, so a source change does not refetch them.
# GOTOOLCHAIN=local keeps the pin above: no toolchain download mid build.
FROM --platform=$BUILDPLATFORM golang:${GO_VERSION}-alpine AS mods
ENV CGO_ENABLED=0 \
    GOTOOLCHAIN=local \
    GOPATH=/go \
    GOMODCACHE=/go/pkg/mod \
    GOCACHE=/go/cache
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download

# The client artifacts are generated and gitignored (#125), so this stage is
# the thing that makes them. It cannot inherit a bundle from the build context
# and must not: a copy that came from a checkout is exactly the stale artifact
# the issue is about, and the image is the one place where a stale page ships
# to someone who did not build it.
#
# So it runs ./build.sh artifacts — the tree's own one build sequence — which
# needs node (esbuild), a wasi-sdk clang for the filter, and Go for two of the
# four artifacts. That is the cost option C moved: no clone pays it, and the two
# things that publish something (this file and CI) do.
#
# The base is node's Debian build, not alpine, and that is not a preference: the
# pinned wasi-sdk clang is a glibc binary (libLLVM, libstdc++, libedit, libtinfo
# from its own lib/), so it does not run on musl. Alpine here would fail at the
# first filter compile with "not found", which reads like a missing file and is
# a libc mismatch. debian-slim is the smallest base the pin actually runs on.
#
# This stage has never been `docker build`-tested. Every step is written to be
# checkable by reading it — the paths are all tracked files, and the script it
# calls is the one the fresh-clone CI job runs from a real clone on every push.
FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-bookworm-slim AS client
ENV CGO_ENABLED=0 \
    GOTOOLCHAIN=local \
    GOPATH=/go \
    GOMODCACHE=/go/pkg/mod \
    GOCACHE=/go/cache \
    PATH=/usr/local/go/bin:$PATH
# curl and ca-certificates are for the pinned wasi-sdk fetch below; the Go
# stage is alpine for its Go, and this one is Debian for the clang.
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
# Go comes from the pinned image above, so this stage and the server stage
# compile with one toolchain.
COPY --from=mods /usr/local/go /usr/local/go
COPY --from=mods /go/pkg/mod /go/pkg/mod
WORKDIR /src
COPY . .
# The bundler, the checker and the filter check's loader: one install, from the
# lockfile, so a version bump here is the commit's, not the registry's.
RUN npm ci --prefix client
# The wasi-sdk version and its checksum come from tools/fewasm/wasi-sdk.env
# through the script that verifies them, so this file names neither.
RUN tools/fewasm/wasi-sdk.sh /opt/wasi-sdk
# The whole artifact sequence, from source, in the order build.sh defines. The
# pack inside it refuses a missing or empty filter pair and a key agreement
# module that its record (static/pq.wasm.sha256, written by the stage above it)
# does not name, so a broken or stale bake fails here and never reaches a page.
RUN WASI_SDK_DIR=/opt/wasi-sdk ./build.sh artifacts
# And the four the server serves, stated again: a stage that half-succeeded must
# not reach the next one. The archive is the fifth, and the server stage copies
# it out of here by name.
RUN test -s static/app.js && test -s static/pq.wasm && test -s static/fe.wasm \
 && test -s static/fe.q8 && test -s static/fe.tier && test -s packed/static.tgz

# The server is the only target dependent step: trimmed, stripped, no VCS
# stamp, so the same source and toolchain give the same bytes on every host.
# GIT_COMMIT is compiled in rather than written to a file, so the archive stays
# a function of static/ alone and the page still reports its build.
FROM --platform=$BUILDPLATFORM golang:${GO_VERSION}-alpine AS server
ARG TARGETOS
ARG TARGETARCH
ARG GOAMD64
ARG GIT_COMMIT=unknown
ENV CGO_ENABLED=0 \
    GOTOOLCHAIN=local \
    GOPATH=/go \
    GOMODCACHE=/go/pkg/mod \
    GOCACHE=/go/cache
WORKDIR /src
COPY --from=mods /go/pkg/mod /go/pkg/mod
COPY . .
# The embedded client is the packed archive, never the loose files: only
# packed/static.tgz crosses from the client stage. packed/README is in the COPY
# above with the rest of the tree, so `//go:embed packed` matches here as it
# does in a clone — and if this copy is ever dropped, the build still succeeds
# and the image's first start prints the one line asking for the artifacts,
# which is the failure the placeholder was chosen for.
COPY --from=client /src/packed/static.tgz packed/static.tgz
RUN GOOS=${TARGETOS} GOARCH=${TARGETARCH} GOAMD64=${GOAMD64} \
    go build -trimpath -buildvcs=false \
      -ldflags "-s -w -X main.commitID=$(printf %.7s "$GIT_COMMIT")" -o /out/stanze .

# Optional in-browser transcription files. Left at their empty default the
# stage makes an empty /vosk and the image is still the one binary above. Given
# VOSK_MODEL_URL (and VOSK_MODEL_SHA256, recommended) the stage fetches the
# library and one model with the repo's own script, and the image carries them,
# so the server runs with -vosk-dir /vosk and needs no host files at all.
# VOSK_MODEL_LANG is the label of that model, en by default; a second language
# is a second build, or a directory of models mounted over /vosk.
ARG VOSK_MODEL_URL=
ARG VOSK_MODEL_SHA256=
ARG VOSK_MODEL_LANG=en
FROM --platform=$BUILDPLATFORM alpine:3.20 AS vosk
ARG VOSK_MODEL_URL
ARG VOSK_MODEL_SHA256
ARG VOSK_MODEL_LANG
COPY tools/fetch-vosk.sh /fetch-vosk.sh
RUN if [ -n "$VOSK_MODEL_URL" ]; then \
	apk add --no-cache curl && \
	MODEL_URL="$VOSK_MODEL_URL" MODEL_SHA256="$VOSK_MODEL_SHA256" LANG="$VOSK_MODEL_LANG" sh /fetch-vosk.sh /vosk; \
	else \
	mkdir -p /vosk; \
	fi
# The multilingual engine is never built into the image: its one model is
# 348 MB and the rest of its bundle is a download of its own, so the stage only
# makes an empty /omni and an operator mounts the directory there (or runs with
# -omni-dir pointing at it). Empty means the engine is not offered.
RUN mkdir -p /omni

FROM scratch
# Only the binary: the client and the done list are embedded.
COPY --from=server /out/stanze /stanze
# The transcription directory is empty unless the build asked for a model; the
# server offers the feature only when the library and a model are there.
COPY --from=vosk /vosk /vosk
ENV VOSK_DIR=/vosk
# The multilingual directory holds nothing in this image on purpose; mount a
# bundle over /omni (or pass -omni-dir) to offer that engine as well.
COPY --from=vosk /omni /omni
ENV OMNI_DIR=/omni
# scratch has no /etc/passwd, so nobody is named by number. It matches the
# runAsUser of the deployment and holds no privileges the binary could use.
USER 65534:65534
# Documentation only. TURN needs its UDP port and its relay range published at
# run time (-turn-port, -turn-min-port, -turn-max-port); EXPOSE cannot describe
# a UDP range, and publishing is a run time decision anyway.
EXPOSE 8095
ENTRYPOINT ["/stanze"]
