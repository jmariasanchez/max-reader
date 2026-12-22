# Browser compatibility and OCR measurements

Both cached graphs ran in headless Chrome on Apple silicon using ONNX Runtime Web 1.22.0 (single-threaded WASM). Node 26.13.0 drove Playwright, not inference. The check runs each graph independently on a zero-filled float32 tensor and asserts the first output's type, shape and finite values. It also renders a line of text to a canvas, runs the recognizer on those pixels, decodes with the pinned dictionary and compares the exact result. Observed on December 22, 2026:

```text
Chrome 159.0.8154.113
det: 1x3x320x320 -> float32 1x1x320x320
rec: 1x3x48x320 -> float32 1x40x6906
Line read: Welcome home
```

## Two small model pairs on the same Mac

In three independent headless Chrome runs per pair on an Apple M4, both detected the line region and decoded `Welcome home` exactly. Each number below is the range of three medians. Each median uses 15 timed `session.run` calls after a shape check and two warmups per graph, one WASM thread. Model load, drawing and CTC decoding are excluded. The harness checks SHA-256 before startup.

| Pair | ONNX bytes (excluding dictionary) | Detector, 320 × 320 | Recognizer, one line |
| --- | ---: | ---: | ---: |
| PP-OCRv6 Tiny, FP32 | 6,243,229 | 20.5–20.9 ms | 9.1–9.5 ms (320 × 48) |
| SumoOCR tiny, INT8 | 1,900,750 | 27.3–27.9 ms | 6.3–6.4 ms (320 × 40) |

SumoOCR has the smaller download and faster line recognizer here. PP-OCRv6 has the faster detector here, a wider character set and an existing native Rust backend in Max Reader. SumoOCR is a comparison only, not an app dependency. This tests a detector response above 0.5 in the printed band and a separate known line crop, not detection box recovery, PDF rendering, accuracy over a corpus, other browsers or native throughput. The native suite separately checks two bitmap-only PDF pages.

## Reproduce from the repository root

Use installed Google Chrome, Node and npm on macOS with verified `det.onnx`, `rec.onnx` and `inference.yml` already in `~/Library/Caches/max-reader/ppocr-v6-tiny/`. Set `JCODE_SCRATCH_DIR` to an absolute scratch directory outside the repository. One-time setup downloads only development packages from npm:

```sh
work="${JCODE_SCRATCH_DIR:?Set a scratch directory}/browser-check"
mkdir -p "$work"
(
  set -eo pipefail
  cd "$work"
  export TMPDIR="$PWD"
  curl -fsSL https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.22.0.tgz |
    tar xz package/dist/ort.wasm.min.js package/dist/ort-wasm-simd-threaded.mjs package/dist/ort-wasm-simd-threaded.wasm
  npm install --ignore-scripts --no-audit --no-fund --cache "$PWD/cache" --prefix "$PWD" playwright-core@1.56.1
)
```

Run or repeat offline:

```sh
node scripts/check-browser-ocr.mjs
```

For the optional [SumoOCR tiny](https://huggingface.co/docsumo/sumoOCR-tiny) comparison, stage the pinned files in scratch once, then run the same check with `--sumo`:

```sh
work="${JCODE_SCRATCH_DIR:?}/browser-check"
mkdir -p "$work/sumo"
base=https://huggingface.co/docsumo/sumoOCR-tiny/resolve/09471fb1612668491f9904a14e0407e76d7aaae8/sumoocr/models
for file in det.onnx rec.onnx rec.classes.json; do
  curl -fsSL --proto '=https' --proto-redir '=https' "$base/$file" -o "$work/sumo/$file"
done
node scripts/check-browser-ocr.mjs --sumo
```

Playwright launches a fresh temporary Chrome profile and intercepts page requests to a dummy origin, serving only the test page, runtime files and models from local storage. Other page requests are blocked. No server, user browser profile or OCR service is needed. A failed inference or assertion exits nonzero.
