# Max Reader for the web

Public beta: https://max-reader-blood.vercel.app

Open the reader to start with *The Night Ferry*, copied from `../src/book.rs` so a page never needs the Rust build. Choose **Open book** for a local EPUB or PDF. The wordmark opens the library. The chapter label opens contents, bookmarks and history. Space plays/pauses, arrows seek, B bookmarks, Ctrl/Cmd F searches, Escape closes a panel or cancels narration. The narrator opens voice preview. Settings includes the model, offline lock, OCR and WAV export. No book content is sent to a service. There is no application server, analytics, remote font, account system or production API.

**Privacy & local data** in Settings explains browser-profile access, Vercel requests and public model downloads from Hugging Face. **Offline cache** shows saved speech bytes. Clearing voices stops narration and removes the cached model files after confirmation, without clearing books, bookmarks or OCR. Clear this site’s browser data to remove the entire library. Always retain original files.

## Reproduce

Tested on Apple Silicon macOS, Node 26.13.0, Chrome 159.0.8154.113, Clang 21.1.8 with wasm32, Homebrew LLD 23.1.8, Blood 0.0.19. The official macOS arm64 archive SHA-256 matched the upstream release digest `7cbb55dae59d7224e2d1fb1c6a204a4d360105c258f7a8a0e463637ced922128`. Installed at `~/.local/blood/blood` with the packaged `std-store`, exposed via `~/.local/bin/blood`. This release's WASM guide is in `blood guide ffi`, not a standalone topic. `core/package.lock` pins both first-party packages to the compiler release. Run from `web/`:

```sh
npm ci --ignore-scripts
npm run check
npm run build
npm test
python3 -m http.server 4781 --bind 127.0.0.1 --directory dist
# Another terminal, also from web/:
node tests/reader.mjs http://127.0.0.1:4781
node tests/beta.mjs http://127.0.0.1:4781 chrome
# Optional browser coverage:
npx playwright install firefox webkit
node tests/beta.mjs http://127.0.0.1:4781 firefox
node tests/beta.mjs http://127.0.0.1:4781 webkit
```

Use a clean build directory. Use localhost or HTTPS for WebCrypto, AudioWorklet and service workers. Browser tests use installed Chrome. The reader integration test downloads real Apache-licensed speech assets into a fresh browser context, not into `dist`. Only deploy `dist/`, never a model directory, a workspace or an authenticated browser profile. The static `vercel.json` is copied there during the build.

## Decisions and boundaries

- `core/` is capability-free Blood, compiled to an import-free wasm32 cdylib. Pure reducers own position bounds, passage stepping, bookmarks and MRU history, playback transitions, source permissions, digest/size decisions, a pinned registry, UTF-8 segmentation and a folded substring index. `src/core.js` owns WASM buffer lifetimes. Browser state is persisted by `store.js` using IndexedDB. Search returns up to 100 matching passages, not full-text ranking. The UI uses DOM text, native forms, dialogs and ranges instead of the `pkg/ui/web` scene's 12-plane frame ABI, canvas renderer and separate accessibility projection. This keeps text selectable and reflow native. No comparative UI benchmark is claimed.
- `documents.js` adapts files to sections, outline and optional rendering. The native `pkg/pdf` probe returned 134 bytes of glyph codes rather than `Café 世界` on the two-page Unicode fixture and no raster image for scan pages. PDF.js decoded the text, resolved named destinations and rendered the scans. A 2,000-page mixed PDF extracted in 230 ms in one isolated Chrome run. Password-protected PDFs must be unlocked separately. Complex columns, math and reading order can be imperfect.
- The ZIP/XML WASM spike read two EPUB spine items in 221,628 bytes of standalone WASM. In the shipped core, `pkg/zip` and `pkg/xml` verify and locate the container and OPF for archives up to 32 MiB. Larger files stay out of linear memory. Bounded fflate extraction selects HTML and navigation files, then inert HTML templates and DOMParser recover text, spine order, EPUB 3 nav and NCX. Not a fixed-layout or DRM reader. Input limit 512 MiB. Large books are processed eagerly and can exceed available memory.
- `speech.js` verifies each asset, then gives local Blob URLs to the official `phonon-tts@0.10.0` WASM worker. It already streams cancellable PCM and includes normalization, tokenization and codec inference. No custom neural port or Blood crypto/TLS. The runtime's `q8` GGUF entry also loaded actual Q4K files in the benchmark. One CPU worker, no shared-memory threads, no COOP/COEP. `output.js` and `player.js` handle streaming, Media Session controls via `app.js`, and pitch-changing 0.5x to 2.5x resampling. Export is original-speed mono PCM WAV, passage or section up to 20 minutes. No M4A.
- The shell precaches 229 static assets (11.29 to 11.32 MB uncompressed) in the background including PDF support, fonts and only the compatible speech runtime, selected with Phonon’s SIMD probe. This avoids a redundant 5.38 MB or larger download. Initial reader files total 516,215 bytes before transfer compression. The lock is persisted and enforced by the service worker, including across restarts. Model files stay in IndexedDB. Browser eviction, private mode, low quota, or another deployment origin can make a cache unavailable. OCR is requested only on **Scan this PDF page**: Tesseract English LSTM, 5,950,082 bytes total for worker, SIMD WASM and gzipped data. It is independent of narration language. OCR text is stored per page locally.

## Segmentation benchmark, December 23, 2026

With the web build and the native release dependencies already built, run `node tests/segmentation.mjs` from `web/`. Requires `rustc` and one matching release `.rlib` per dependency in `../target/release/deps`. On Apple M4, 400 copies of the same story (581,598 UTF-8 bytes) produced 9,200 matching trimmed passages. After four warmups, 31 runs gave the following times:

| Segmenter | Median | p95 |
|---|---:|---:|
| Native Rust release | 4.332 ms | 5.621 ms |
| Blood WASM + JavaScript bridge, Chrome 159 | 7.600 ms | 12.000 ms |

The browser path took 3.27 ms more at the median. It includes paragraph splitting and JS/WASM transfers. Neither run measures document decoding, layout, model downloads or speech inference. Speech still uses Phonon, not Blood.

## Model audit and measurements, December 22, 2026

Source: unauthenticated `https://huggingface.co/api/models/gradium/phonon-<name>?blobs=true` plus `gradium/phonon-voices` and its `voices.jsonl`. Full revisions, file pins, language, speaker lists and runtime settings are in `core/catalog.blood`. Compiled registry cross-checked against those API responses. Weights column excludes config, tokenizer and voice. Q8 is the default because it yielded the lowest TTFA and RTF on this host. Q4K saved 9,437,184 bytes. This is not a listening-quality ranking.

| Gradium repository | Format | Weight bytes | License / gate | Load ms | TTFA ms | RTF | Peak renderer RSS KiB |
|---|---|---:|---|---:|---:|---:|---:|
| phonon-31m-en | Q8 | 64,512,352 | Apache-2.0 / open | 173.9 | 41.3 | 0.117 | 657,904 |
| phonon-31m-en | Q4K | 55,075,168 | Apache-2.0 / open | 253.4 | 67.4 | 0.141 | 616,320 |
| phonon-13.3m-en | Q8 | 22,149,792 | CC BY-NC 4.0 / auto | unmeasured | | | |
| phonon-6.8m-en | Q8 | 14,625,440 | CC BY-NC 4.0 / auto | unmeasured | | | |
| phonon-4.5m-en-9voices | Q8 | 11,505,152 | CC BY-NC 4.0 / auto | unmeasured | | | |
| phonon-40m-multilingual | Q8 / Q4K | 74,553,568 / 60,397,792 | CC BY-NC 4.0 / auto | unmeasured | | | |

`node tests/bench.mjs /path/to/verified-public-31m-files` runs one cold Chrome process per quantization on the first two story sentences with Reuben, no persistent worker cache, loopback files. Load includes model transfer from loopback and startup. TTFA is from ready to first PCM, not download time. RTF is generation time divided by generated seconds. Sampled at 50 ms via `ps`, RSS sums browser renderer processes, includes shared memory and is not an exact heap peak. Baselines were 260,928 and 259,648 KiB respectively. Asset bytes including config, tokenizer and embedding: 65,051,089 and 55,613,905. Audio: 10.48 s / RMS 0.0720 and 10.64 s / RMS 0.0673, finite mono 24 kHz. The integrated local app's cold click to first AudioWorklet start with remote Q8 download was 7.58 s in the final local run. Network speed varies.

The only speech downloads are public 31M files and selected public voice embeddings. English choices include Reuben, Zoey and Freya. The international selector maps en/fr/de/es/pt to matching normalization and embeddings. No extra single-language 40M repositories. The gated models require explicit noncommercial consent and user-provided checkpoint files. No Hugging Face token, license acceptance or gated download was used. WebCrypto SHA-256 verifies public assets and all GGUF pins. For gated JSON with no published SHA-256, the published Git blob ID and size are checked at import and a local SHA-256 is stored and rechecked. This is weaker than a publisher-provided SHA-256. Local-file mismatch rejection was tested, but actual gated synthesis, quality, voice table aliases and speed remain unverified.

## Public beta checks, December 23, 2026

- Reran `npm run check`, `blood test --seeds 0:128`, `npm run build`, `npm test`, `npm audit --omit dev`, JavaScript syntax checks, `git diff --cached --check` and distribution inventory/credential checks. All seven Blood tests are in the full suite. The separate property run exercises 512 cases and excludes the three non-seeded tests. The same two upstream advisory lints remain. No gated files are shipped. The five model pins and voices were checked again against public Hub metadata.
- `tests/beta.mjs` exercises a fresh 390×844 profile, one cached Phonon runtime, privacy disclosure, real Q8 narration, locked reload and replay, cancel/confirm cache removal, preserved bookmarks and blocked playback after removal. WebKit 27.2 exposed a private-profile Blob storage failure. A binary fallback now supports voice and book storage, including a separate EPUB reload check. Firefox 162 exposed a redirected fetch stall and premature restoration of the lock control. Streaming the CORS-approved response and disabling form restoration fixed these. Both engines completed the unchanged test. Playwright WebKit is not a physical device or desktop Safari. macOS Safari remote automation was disabled and left unchanged.
- Both Chrome suites passed on [the inspected release candidate](https://max-reader-blood-lwymq7gc6-jose-sanchezs-projects-3e7a6ba8.vercel.app) with no page or console errors. Cold Q8 playback started in 10.92 seconds including download. One concurrent loopback run failed to precache the shell. The unchanged reader test passed on serial retry (7.93 seconds cold). Verified all 230 shell manifest hashes and three optional OCR hashes against the built files.
- Use `node tests/reader.mjs https://max-reader-blood.vercel.app` and `node tests/beta.mjs https://max-reader-blood.vercel.app chrome` for the anonymous release checks. Run without any `READER_COOKIE` in the environment. Network transfer times vary.

## Original preview checks, December 22, 2026

- `blood test` reported 7 passed, 0 skipped. `blood test --seeds 0:128` exercised four properties (512 cases, excluding three ordinary cases by design, included in the full suite). `blood check` succeeded. `blood lint` exited successfully with two upstream `large_copy_struct` advisories on `xml.Token` and `zip.CdEntryMeta`. Release build: 282,322 bytes (116,501 gzip), zero WASM imports. Checked all 64 source-policy flag combinations in compiled WASM. `node --check` on JS and build/test scripts, `npm audit --omit dev` (0 vulnerabilities), distribution file-type and token-pattern checks, Git status and `git diff --check` completed. The native Rust application was not rebuilt or changed.
- Isolated `blood test` probes exercised four PDFs, plus EPUB ZIP and XML. The supplemental RFC 9110 scratch test harness was refused because its final debug expression returned a Boolean instead of unit. A standalone diagnostic built in release and debug mode parsed 194 pages and extracted 468,982 bytes, but its UTF-8/title check failed. In the actual reader, PDF.js showed the correct title, 194 pages, 10,821 passages, 505 combined outline/page rows and a working search for “representation”. Real-file Chrome probes also exercised a 2,000-page fixture, CJK text, nested outlines, scan rendering and EPUB. `npm test` covered generated Unicode PDFs, outlines and image pages, malformed EPUBs, inert HTML, EPUB nav/NCX and expansion limits, exact English OCR and failures, offline lock, restart, update and external-request blocking.
- **Local and final preview**: `tests/reader.mjs` in fresh headless Chrome sessions at 1366×900 and 375×812 exercised the sample, arrows, bookmarks, history, search, dark/light theme, gating and bad-file rejection, Play/Pause/Resume, mid-speech seek/cancel, speed controls, Q8/Reuben to Q4K/Zoey switch, 149,804-byte nonempty 24 kHz WAV, disconnected reload and cached playback, blocked uncached speaker, local EPUB, PDF Unicode and outline, OCR on demand, library and reading-position persistence. Both ended with zero page or console errors. A preliminary run exposed the speaker list being collapsed on language change. The UI now reveals it and the unchanged test passed. Also inspected desktop 1440×930 and mobile 390×844 screenshots. Cold preview play to worklet start was 9.43 s including the download. Physical phones, Safari and Firefox were outside this initial run. No subjective listening or OS media-key test.
- Vercel CLI 60.1.3, scoped to the separate `max-reader-blood` project, dry-run then static deployment. **Deployment incident:** the first deployment was classified as production and automatically aliased despite the explicit `--target preview` flag. The newly assigned public `max-reader-blood.vercel.app` alias initially returned 200. It was detached with `vercel alias remove` and repeatedly confirmed 404, including after the final deploy. The original deployment record was not deleted. Only static files were exposed, no user books, narration weights or credentials. Do not rely on the target flag alone for a brand-new project.
- `vercel inspect` confirmed both subsequent deployments as preview, including final `dpl_euqMDmtSLd9o9TMbSL25yq84A179`. The protected site redirects unauthenticated users to Vercel. Used short-lived project authentication only on that exact origin, without modifying protection. Live responses matched local bytes for core WASM, PDF worker, OCR WASM and service worker. Verified `application/wasm`, JavaScript MIME, revalidation and SW `no-cache`, SPA fallback on `/read/sample`, no COOP/COEP and successful real Hugging Face downloads. The earlier preview also passed Chrome navigation, private model selection UI, speech, seek and disconnected replay.
