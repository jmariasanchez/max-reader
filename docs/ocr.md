# PDF text and local OCR on macOS

`Pdf::open` retains a PDFKit document on the document worker. `text(index)` uses zero-based page numbers and returns PDFKit text if it contains any non-whitespace character. Otherwise Core Graphics draws that page's rotated crop box onto white at up to 3 pixels per PDF point, capped at 2,048 pixels on the longest edge. The RGBA buffer is at most 16 MiB. This cap does not include internal PDF decoding or inference memory.

Only the first page needing OCR initializes the CPU engine. Subsequent scanned pages in the same open document reuse it. Inference runs locally using `qppocr` 0.5.0, `Tier::Tiny`, with parallel Rust kernels, no ONNX Runtime and no external OCR executable. No pages or text are sent to a service.

## Why this model (December 2026)

For ordinary PDFs the cheapest model is none. For scans, the priorities were a small download, CPU inference, browser-compatible exports and extracting prose rather than reproducing a layout. The comparisons below informed selection, not a claim of fastest OCR on every workload.

- [PP-OCRv6, released June 11, 2026](https://github.com/PaddlePaddle/PaddleOCR/releases/tag/v3.7.0), offers Tiny (1.5M), Small (7.7M) and Medium (34.5M). The [authors' comparison](https://github.com/PaddlePaddle/PaddleOCR/blob/main/docs/version3.x/algorithm/PP-OCRv6/PP-OCRv6.en.md) reports 0.96 seconds for Tiny versus 5.82 for PP-OCRv5 Mobile on M4 with PaddlePaddle. Tiny trades accuracy for speed. These are not measurements of this reader's Rust runtime.
- [OCRia-nano-1, November 23, 2026](https://arxiv.org/abs/2611.38018), uses 8.1M parameters and adds table and layout recovery. A better candidate when those features matter, but its multi-core CPU benchmarks aren't directly comparable. The paper describes modified OpenRAIL weights.
- [OCRia-nano-1.5](https://www.llamaindex.ai/blog/introducing-ocria-nano-1-5) now uses 32M parameters (55 MB) and supports [browser inference with LiteParse WASM](https://developers.llamaindex.ai/liteparse/guides/browser-usage/). The published throughput of 26 pages per second is for a 16-core machine, not a browser or this reader. Its structured output is less important here than the size of the reader and its models.
- [SumoOCR tiny](https://huggingface.co/docsumo/sumoOCR-tiny) is a December 2026 alternative for Latin-script documents. Its detector and recognizer total 1.04M parameters, with about 1.9 MB of INT8 ONNX files. It had a faster recognizer but slower detector in our [same-browser comparison](browser-check.md). The smaller vocabulary (758 classes) and different quantized graph are not drop-in replacements for the Rust backend. It is not downloaded by the reader.
- [PaddleOCR.js](https://github.com/PaddlePaddle/PaddleOCR/blob/main/paddleocr-js/packages/core/README.md) documents explicit `PP-OCRv6_tiny_det` and `PP-OCRv6_tiny_rec` names. Selecting only `PP-OCRv6` would default to Small. We [tested the actual ONNX graphs in Chrome WASM](browser-check.md) without requiring a web runtime for the app.

## First use and offline setup

The first scan requires about 6.3 MB of downloads from Hugging Face unless already cached. Use **Reading voice → Download scan models** or `target/release/max-reader prepare --ocr-only` to set up ahead of time. Repeat with `--offline` to check local files without starting downloads. Whole-book search uses only embedded text unless you explicitly include scans. If setup fails during an OCR search, the worker keeps partial results and reports the error instead of repeating the same failed request on later pages.

To run the native tests, install Apple's command line tools and run from the project root:

```sh
cargo test --lib pdf::tests -- --include-ignored --nocapture
shasum -a 256 ~/Library/Caches/max-reader/ppocr-v6-tiny/*
```

If a Nix compiler wrapper cannot find `-liconv`, prefix the Cargo command with `LIBRARY_PATH="$(xcrun --show-sdk-path)/usr/lib"`.

The tests use Core Text and Core Graphics to create a temporary 2,000-page PDF, check first and last embedded pages and title, and recognize two bitmap-only pages. `cargo test --lib pdf::tests::lazy_large_pdf` exercises only the offline path. For an offline machine, copy the three files from a populated cache to the same directory under that user's home. Missing or mismatched files trigger a new download when OCR starts. Files are checked before use and new downloads installed by atomic rename. Failure to obtain verified weights returns an error, not guessed text.

## Model provenance

Official PaddlePaddle PP-OCRv6 Tiny ONNX exports on Hugging Face, pinned in `src/pdf/ocr.rs`:

- [Detection](https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_det_onnx/tree/2ba1506c0380b8f0b03dd142459aac66d4421f6c): `inference.onnx` cached as `det.onnx`.
- [Recognition](https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_rec_onnx/tree/2612ab37152ae0a677521bae4e1e3d4fb4cf7c30): `inference.onnx` cached as `rec.onnx`, plus `inference.yml` for its ordered 6,904-character dictionary.

The two ONNX SHA-256 values come from `qppocr` 0.5.0 `src/models.rs` (`UPSTREAM_SHA`). The YAML SHA-256 was computed from the official recognition export. No model files are bundled.

## Limits

Locked PDFs must be unlocked separately. Mixed pages with even a small text layer do not trigger OCR. The optional 180-degree classifier is disabled, so upside-down scans without PDF rotation metadata may fail. Very small type, noisy scans, unsupported scripts, tables and reading order in columns may produce incomplete or incorrect results. A blank page may yield an empty string. First-use downloads and recognition block the document worker, not the UI thread.
