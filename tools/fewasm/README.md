# FastEnhancer wasm tier

A browser build of the FastEnhancer denoiser (`faster-enhancer.c`) that
replaces the 14.8 MB ONNX Runtime graph with a 150 KB module and a weight blob
of 121 KB (base), 236 KB (small) or 565 KB (medium). The page runs Small on
incoming streams.

`engine/` is the upstream C tree with the wasm tier added. The ARM and x86
kernel files, the native test runners and the offline tools are left out; this
copy builds for wasm32 only.

- `src/qgemm/wasm/` — int8 and fused fp32 GEMM kernels, the K=20 attention
  variant, both GRU forms, and the prefault stub, written in wasm SIMD128.
- `src/fft/fft_wasm.c` — the 1024 point real FFT for wasm.
- `src/winograd/fe_winograd.c` — wasm quantise and fused fp32 epilogues.
- `src/internal/fe_fp16.h` — software fp16 conversion, because wasm has no
  fp16 arithmetic.
- `src/fe_web.c` — the one browser entry point, `fe_web_frame`.

## Build

    ./build.sh                               # the tier in ./tier, into build/
    CC=/path/to/clang ./build.sh             # medium, writes build/fe.wasm
    TIER=small CC=/path/to/clang ./build.sh out   # the tier the page runs
    TIER=base  CC=/path/to/clang ./build.sh out   # smallest tier

The tier the tree ships is the one line in `tier`, and that is the only place
it is written: `tools/fe-check.mjs` reads the frame size from the worklet it
serves, so a build argument and a check cannot disagree about which bake this
is.

The build needs `clang` with the wasm32 target and `wasi-libc`. The version the
module is compiled with is pinned in `wasi-sdk.env` — the URL and the sha256,
read by `wasi-sdk.sh` and by the image — so a bump is one edit in one file. The
result is a reactor module: no `_start`, and the host makes the two frame
buffers with `malloc` and calls `fe_run(in, out)`. The engine keeps its
streaming state in globals, so one module instance is one stream.

The `static/fe.wasm` the build produces is the tier in `tier` (small, today)
compiled with the pinned `wasi-sdk` clang and `-O3`. It is generated and
gitignored, so no hash of it lives in the tree to go stale; the module records
the tier and frame it was baked at in `static/fe.tier`, and `tools/fe-check.mjs`
proves that record, the module and the worklet agree. `tools/fe-gain.mjs`
measures what the pair does to the audio it is handed (the voice's own level,
the noise bed removed, one frame in per frame out, a silent frame out silent,
the worklet's whole-frame delay) and fails if any of its mutations stops
failing its own check; its header lists what it does not measure. Both run in
`./build.sh fe` and in CI.

A matching bake is byte-identical to the one #113 shipped, which is how the
regeneration was checked when the artifacts left git.

## State

- Output matches the reference build byte for byte over 800 frames, so the
  SIMD128 tier is the same arithmetic in the same order.
- 25 dB SNR against the native engine on the same input. The gap is the int8
  quantisation of the native path itself, not a logic difference.
- 1.4 ms per frame median, 1.9 ms at the 95th percentile, for 10.67 ms of audio
  (512 samples at 48 kHz) under Node, small tier. Medium is 3.8 ms for 6.67 ms
  of audio. Native Medium is 0.57 ms, ONNX Runtime wasm 2.75 ms.
- 32.9 dB SNR against the ONNX model at 512 hop over 800 frames, correlation
  0.9997, small tier; medium reaches 35 dB at 320 hop.
- One fixed tier: SIMD128, which every browser that can run the page has. No
  runtime CPU detection.
- On a phone, keep one instance per stream and drop frames rather than queue
  them; the state is per stream and it cannot be shared.

## Licence

`engine/` is MIT, see `engine/LICENSE`. It is a modified copy of the upstream
tree; the modifications are the wasm tier files listed above.
