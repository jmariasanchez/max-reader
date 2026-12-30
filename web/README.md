# Max Reader for the web

[Open Max Reader](https://max-reader-blood.vercel.app) · [0.2.1 source release](https://github.com/jmariasanchez/max-reader/releases/tag/v0.2.1)

Start with *The Night Ferry*, choose **Open book** (Ctrl/Cmd O), drop a local EPUB or PDF onto the reader, or resume from **Library**. **Previous**, **Play** and **Next** stay at the bottom while you scroll. Click the page or chapter number to jump directly by number, browse contents, revisit bookmarks or see history.

If the reader stalls while opening your library, choose **Reload reader**. If your last book cannot reopen, the sample is available while you retry. Cancelling the restore also leaves the last book selected for the next launch.

If another tab blocks a library save, choose **Read without saving** to start immediately. The reader also switches to this mode after ten seconds of waiting. Keep your original file. Your new reading position and bookmarks will only last in that tab.

If Play reports that storage is busy, let any other save finish and choose **Try again**. The reader waits to check your saved voices before starting a download. You can also choose **Use device voice** when a local voice is available.

Page turns and narration skip sections without text. If a PDF only has scans, turn through it and choose **Scan page** where you want to read. An exact jump can also land on a page without text. The reader only shows the original image if you ask for **View original** in **Aa → Scanned pages**. It reads visible PDF text and choice fields when available, excluding password fields.

Space plays or pauses. Left and right move by passage, Shift + left or right turns a page or chapter, B bookmarks, Ctrl/Cmd F searches, and Escape closes a panel or stops narration. On a phone, the small arrows beside the slider move by passage. The arrows beside Play turn pages or chapters. Release the slider to start at the new position.

**Listen on a phone.** Tap Play to hear the highlighted passage. The default Reuben voice needs a 65.1 MB download the first time. You can cancel during setup. Tap the narrator for **Preview voice**, **Test sound** or **Offline voices**. If the browser reports a matching local voice, **Use device voice** starts reading without a model download. This choice is for live reading only. On browsers without word positions it resumes from the beginning of the passage. Exports use the selected reader voice.

**If you hear nothing**, run **Test sound**. This plays a short tone through the same audio path without opening the microphone, downloading anything or moving your place. Check the media volume and selected output, including headphones or Bluetooth. If the tone plays, try **Preview voice**. After an interruption, tap **Try again** to continue at the highlighted passage.

**Aa** opens reading settings for text size, theme and typeface. Expand **Developer mode** there for models, scan tools and short audio clips. **Offline cache** has its own section. No book content is sent to a service.

**Privacy & local data** in Settings explains browser-profile access, Vercel requests and public model downloads from Hugging Face. **Offline cache** shows saved speech bytes. Clearing voices stops narration and removes the cached model files after confirmation, without clearing books, bookmarks or OCR. Clear this site’s browser data to remove the entire library. Always retain original files.

## Reproduce

Tested on Apple Silicon macOS, Node 26.13.0, Chrome 159.0.8154.113, Clang 21.1.8 with wasm32, Homebrew LLD 23.1.8, Blood 0.0.19. The official macOS arm64 archive SHA-256 matched the upstream release digest `7cbb55dae59d7224e2d1fb1c6a204a4d360105c258f7a8a0e463637ced922128`. Installed at `~/.local/blood/blood` with the packaged `std-store`, exposed via `~/.local/bin/blood`. This release's WASM guide is in `blood guide ffi`, not a standalone topic. `core/package.lock` pins both first-party packages to the compiler release. Run from `web/`:

```sh
npm ci --ignore-scripts
npm run check
npm run build
npm test
# To repeat just the mobile checks, including the reader layout
npm run test:mobile
python3 -m http.server 4781 --bind 127.0.0.1 --directory dist
# Another terminal, also from web/:
node tests/beta.mjs http://127.0.0.1:4781 chrome
# Optional browser coverage:
npx playwright install firefox webkit
node tests/beta.mjs http://127.0.0.1:4781 firefox
node tests/beta.mjs http://127.0.0.1:4781 webkit
```

Use a clean build directory. Use localhost or HTTPS for WebCrypto, AudioWorklet and service workers. Browser tests use installed Chrome. The beta integration test downloads real Apache-licensed speech assets into a fresh browser context. Only deploy `dist/`, never a model directory, a workspace or an authenticated browser profile. The static `vercel.json` is copied there during the build.

### Mobile regression checks

The 0.2.1 startup check delays the reader download and an IndexedDB write. It checks the first tap after recovery, cancels a stalled EPUB restore, and verifies the saved passage and bookmark on reload. Run `node tests/reader-start.mjs` with `chrome`, `webkit` or `firefox` as the argument. The playback check also holds back the device voice's start event to verify that **Playing** appears only once speech starts.

`npm run test:mobile` uses generated files and a controlled speech worker. It covers PDF compatibility, an interrupted file read, storage failures, small screens, blocked audio, silent output, worker cancellation, stalled rendering, interruption recovery and saved WAV playback. It samples the live AudioWorklet output independently of the Play button. The following runs also exercise the pinned public 31M model locally. Set `PUBLIC_31M` to a folder containing `config.json`, `tokenizer.json`, `model.q8.gguf` and `default-voice.safetensors`.

```sh
node tests/mobile-playback.mjs chrome "$PUBLIC_31M"
node tests/mobile-playback.mjs webkit "$PUBLIC_31M"
node tests/mobile-playback.mjs firefox "$PUBLIC_31M"
```

On December 30, 2026, the real Q8 voice produced measurable 48 kHz worklet output in Chrome, WebKit and Firefox with touch profiles. A separate local WKWebView harness opened a generated EPUB and PDF through Files on the iPhone 16e (iOS 18.5) and iPhone 17 (iOS 26.3) simulators. Both used CPU speech, including the simulator advertising WebGPU. The installed-voice pause, resume and seek check ran on iOS 18.5.

The Chrome CPU run of `tests/endurance.mjs --full --cpu` used the public Reuben voice and the pinned Project Gutenberg text described below. All 1,718 passages across 12 chapters produced matching cues. The 2 h 27 min 34.4 s WAV had zero silent passages and zero clipped samples. This measures generation and export on a Mac.

For a release, also listen on physical iOS and Android phones. Open a local PDF and EPUB, try first playback and a saved voice offline, then pause, seek, background the reader, interrupt audio and return. Check the ringer switch, media volume, speaker and Bluetooth routes. The automated checks can measure samples leaving the worklet but cannot establish what the speakers produced. The older `reader.mjs`, `audiobook.mjs` and `book-flow.mjs` preview scripts refer to controls from previous layouts.

## Decisions and boundaries

- `core/` is capability-free Blood, compiled to an import-free wasm32 cdylib. Pure reducers own position bounds, passage stepping, bookmarks and MRU history, playback transitions, source permissions, digest/size decisions, a pinned registry, UTF-8 segmentation and a folded substring index. `src/core.js` owns WASM buffer lifetimes. Browser state is persisted by `store.js` using IndexedDB. Search returns up to 100 matching passages, not full-text ranking. The UI uses DOM text, native forms, dialogs and ranges instead of the `pkg/ui/web` scene's 12-plane frame ABI, canvas renderer and separate accessibility projection. This keeps text selectable and reflow native. No comparative UI benchmark is claimed.
- `documents.js` adapts files to sections, outline and optional rendering. The native `pkg/pdf` probe returned 134 bytes of glyph codes rather than `Café 世界` on the two-page Unicode fixture and no raster image for scan pages. PDF.js decoded the text, resolved named destinations and rendered the scans. A 2,000-page mixed PDF extracted in 230 ms in one isolated Chrome run. Password-protected PDFs must be unlocked separately. Complex columns, math and reading order can be imperfect.
- The ZIP/XML WASM spike read two EPUB spine items in 221,628 bytes of standalone WASM. In the shipped core, `pkg/zip` and `pkg/xml` verify and locate the container and OPF for archives up to 32 MiB. Larger files stay out of linear memory. Bounded fflate extraction selects HTML and navigation files, then inert HTML templates and DOMParser recover text, spine order, EPUB 3 nav and NCX. Not a fixed-layout or DRM reader. Input limit 512 MiB. Large books are processed eagerly and can exceed available memory.
- The app hashes the same bytes it parses and yields between batches during import. PDF.js uses the legacy main and worker builds for older WebKit. A single IndexedDB transaction records the book file, library entry and last-open pointer. If storage fails, the tab can still display and narrate the book. The search index is built on the first query.
- `speech.js` verifies public files before handing Blob URLs to the `phonon-tts@0.10.0` worker. Mobile, touch, coarse-pointer and narrow layouts use single-thread CPU/WASM. Public Q8 on other desktops can use hardware WebGPU. Q4K and gated models always use CPU. A failed or silent GPU generation can retry on CPU from verified bytes only before audio is released. Invalid or silent speech cannot become a successful cached passage. An explicit offline save must succeed in storage. Live public speech can continue in memory when storage fails.
- `output.js` requests a playback session on the initial tap and checks the audio context again after voice setup. The worklet resamples 24 kHz speech to the device rate and reports levels and gaps in synthesis. Timeouts and interrupted audio return control to the reader. The optional device narrator uses only voices the browser identifies as local and matching the selected language.
- `output.js` groups English abbreviation fragments for narration without renumbering bookmarks, and prepares at most one passage ahead. `player.js` signals highlights on the first rendered sample, passes through 1× audio, and matches overlapping waveforms to preserve pitch from 0.5× to 2.5×. `app.js` handles Media Session. Quick passage and section downloads are limited to 20 minutes. All WAV exports use original-speed mono audio. No M4A.
- The shell precaches PDF support, fonts and only the compatible speech runtime, selected with Phonon’s SIMD probe. This avoids a redundant 5.38 MB or larger download. The service worker enforces the persisted offline lock across restarts. Speech weights stay in IndexedDB. Optional OCR assets use the versioned OCR cache, not the shell. Browser eviction, private mode, low quota or a different deployment origin can make a cache unavailable.

## Update and import costs

Measured on localhost in Chrome 159.0.8154.113. The baseline is `d5ceb48`. The 0.2.0 shell includes the mobile controls and compatibility build of PDF.js. The update changes only the CSS in each version. Run the commands below in `web/` after building.

| Workload | Before | After |
| --- | ---: | ---: |
| CSS-only offline update, including `sw.js` | 240 requests, 11,443,147 bytes | 3 requests, 67,448 bytes |
| Cold install, including `sw.js` | 240 requests, 11,443,171 bytes | 242 requests, 11,600,021 bytes |
| New 33,555,266-byte EPUB, bytes read by `File.arrayBuffer()` | 67,110,532 | 33,555,266 |
| Fresh Q8 + Reuben, bytes re-read by `Blob.arrayBuffer()` for verification | 65,051,089 | 0 |

- `node tests/shell-bench.mjs` counts uncompressed HTTP response bodies with browser HTTP caching disabled. On update the worker rechecks cached bytes against the new SHA-256 pins in batches, copies matches into the new shell and fetches misses. HTML is always refreshed for protected previews. The test keeps a second tab open, closes both, then reopens offline.
- `node tests/shell-bench.mjs --stale-headers` also checks that the worker refreshes JavaScript, PDF modules and WASM with unusable content types. In this run it made six requests. Add `--webkit` or `--firefox` to check those engines. The test simulates a browser exit during activation and checks that startup reclaims obsolete files while preserving a waiting update.
- To update, turn off **Go offline** while connected. Keep the reader open while it saves the new files. In 0.2.0 and later, **Offline cache** shows when an update is ready. Close all reader tabs and reopen. If the browser quit during installation, let it finish online and reopen again. Your library and voice files are stored separately.
- `node tests/reader-controls.mjs` checks a single PDF read and the stored SHA-256 ID. The larger measurement used a synthetic one-chapter EPUB padded with an uncompressed 32 MiB ZIP entry. Reopening it still took one read.
- `node tests/voice-download.mjs --full-size` uses synthetic catalog-sized responses. All four initial requests remain. Offline preparation rechecks every byte with no network requests. Saving rechecks persistent storage even while the selected voice is playing in memory. The test also covers a stalled cancellation, a corrupt saved file and another tab clearing the cache.

## Resumable audiobooks, December 23, 2026

[Protected Vercel preview](https://max-reader-blood-ptwsppq36-jose-sanchezs-projects-3e7a6ba8.vercel.app) · `dpl_8N4o7W6NSqFp3n53DnaoZNmQoEhj` · reader commit `3e938be`. This does not change the public beta.

1. Choose **Export audiobook** to download the whole book as a WAV without changing your place. Pages without text are listed and skipped. Scan them first to include them. A matching saved recording downloads again without resynthesis. A different recording stays available until you confirm replacement.
2. **Stop export**, switching books, seeking or closing the tab interrupts generation. Choose **Export audiobook** again in the same browser profile on the same site to resume a matching draft. Progress is saved every eight passages, or nine to keep a joined PDF sentence together. If the text or voice changed, restore the original selection or **Discard draft**. Discarding a draft does not remove a saved WAV.
3. Under **Saved audio**, choose **Read along from here** to play the saved file without loading the model. Click the desired text or use the page or chapter number to jump. Escape or the Audiobook button returns to normal narration. The inline audio controls are for listening without moving the reader. Older WAVs and snapshots with changed text need a new export to synchronize.
4. **Download audiobook** saves the original-speed 24 kHz mono recording. **Prepare Opus → Download Opus** makes an Ogg Opus copy from that WAV, targeting 32 kbps with chapter tags derived from the outline or section labels. Stay in the panel while encoding. It requires native WebCodecs Opus support and a player that understands these tags to display chapters. No resynthesis or upload. Keep a downloaded backup. Storage and offline access do not carry over to another preview URL.

- `replay.js` caches up to 16 MiB of completed Float32 audio (about 175 seconds at 24 kHz) in this tab. Playback and exports share matching passages by text, model revision, quantization, language, voice and backend. Least recently used audio goes first. A different book, OCR edit or voice change clears the buffer. This cap excludes the model, in-flight audio and player.
- `passages.js` persists completed speech separately in IndexedDB under hashed identity keys. It respects a 256 MiB hard audio limit, a fraction of the browser quota and available space. Recent entries replace the oldest ones. Lookup has a 50 ms budget and queued writes are bounded. The reader still prepares at most one upcoming passage. **Offline cache → Clear recent speech** clears both replay caches, not draft batches, saved files or model assets. Normal narration still prepares a verified voice on startup. Saved read-along needs no voice files.
- `wave.js` converts speech to 16-bit PCM in blocks of at most 256 KiB. `render-book.js` checkpoints each batch's audio, timing and cursor in a single IndexedDB transaction. Once complete it assembles the WAV in browser file storage (OPFS), checks the size, saves the timeline and clears draft data. Cancel before closing the output to preserve an older WAV. Finalization can be retried from a complete draft. OPFS and IndexedDB do not share a transaction. A failure after file close but before saving timing may require reopening Export and resuming.
- Allow 172.8 MB per hour for the WAV, twice that during assembly, plus cache space and any previous version. Standard RIFF limits a WAV to about 24 hours 51 minutes. Browser quota can be lower, private profiles may deny writes and browser storage can be evicted. The compressed file is a separate download, not a replacement for the browser's WAV.

### Release checks

After building, supply a local public 31M directory as in `tests/bench.mjs`. `PG11_TXT` is the UTF-8 plain text of Project Gutenberg #11 from `tests/endurance.mjs`. The script validates a fixed digest of the chapter text. Neither speech weights nor benchmark books are deployed. The only hosted models are the three public Indra Tiny graphs.

```sh
node tests/book-flow.mjs "$PUBLIC_31M"
node tests/checkpoints.mjs chrome firefox webkit
node tests/endurance.mjs --full --weights "$PUBLIC_31M" --book "$PG11_TXT"
```

**Complete-book benchmark.** On Apple M4, Chrome 159, Reuben, Phonon 31M Q8 WebGPU, fresh disk-backed profiles and local model files, all 12 chapters of *Alice’s Adventures in Wonderland* produced **1,718 passages and 1,718 matching cues**. Both runs wrote a 426,201,644-byte WAV lasting 2:27:59.2. The 18,294 chunks were finite, with no clipped samples or silent passages. The final persistent speech cache contained 577 entries (267,901,440 bytes) and the tab replay cache contained 16,727,040 bytes.

| Local run | Voice setup | Export including assembly | Audio / wall time | Peak Chrome RSS | macOS thermal samples |
|---|---:|---:|---:|---:|---|
| Before passage progress fix | 376 ms | 178.59 s | 49.72× | 1.27 GiB | 91 nominal |
| Preview build | 484 ms | 169.30 s | 52.45× | 1.28 GiB | 56 nominal, 30 fair |

The repeat is not evidence that the progress fix made inference faster. Other release tests ran concurrently. RSS sums this Chrome instance's processes every two seconds and can double-count shared pages. Thermal pressure is system-wide, not a temperature. These are complete synthesis runs, not 2.5 hours of continuous listening or an assessment of pronunciation.

`tests/reader.mjs` on the live preview exercised public model downloads, Q8/Q4K and voice switching, mid-speech cancellation, keyboard, theme, search, history, bookmarks, gated rejection, EPUB, Unicode PDF, outline, OCR, offline reload, cached playback and missing-voice rejection on desktop and mobile layouts. No console or page errors. The cold click-to-worklet wait including public assets was 62.92 seconds on this network. Saving the voice in advance is still useful. The build used a 282,322-byte import-free Blood core. Seven cached Blood tests, check, lint, build, npm suite, JS syntax, asset audit and source whitespace checks passed. The verbatim Indra license retains its upstream trailing spaces.

Chrome 159 passed `book-flow.mjs` locally and on the protected preview with locally supplied, verified public speech assets. The test interrupted real speech in passage nine, reloaded, resumed after eight committed passages and compared the saved WAV prefix byte-for-byte. All 23 cues matched. After a disconnected reload, read-along, seek, pause, automatic highlighting, stop and compression required zero synthesis calls. The Night Ferry produced 86.96 s: 4,174,124 bytes WAV versus 334,178 bytes Opus (92.0% smaller), with all three chapter times and matching decoded duration. The preview returned HTTP 200 for the root and `/read/sample`. The tested WASM, exporter, encoder and service worker matched the local build byte-for-byte. The worker used `no-cache` and the core used `application/wasm`.

Chrome, Firefox and WebKit passed `checkpoints.mjs` for interruption during synthesis and file assembly, mismatched revision, stale discard, preservation of the previous file, finalization without new inference and explicit discard. A fast synthetic producer initially skipped passage-level progress when chunk notifications were throttled. The renderer now emits completed passage progress too. A separate narrow-screen probe on all three engines showed no panel overflow and decoded two seconds of Opus. Full read-along and speech-to-Opus acceptance was exercised in Chrome.

Local checks, December 23, 2026: `npm run check`, `npm run build` and `npm test` passed (two existing dependency lint advisories). `node tests/audiobook.mjs "$PUBLIC_31M"` used Chrome with local public weights on a three-page PDF, covering explicit skip, OCR, replacement, 24 kHz download, replay reuse, disconnected reload, playback and removal. `node tests/accelerated.mjs "$PUBLIC_31M" dist "$ZOEY_SAFETENSORS"` covered GPU/CPU and quick export. In a separate two-section EPUB check the first section's PCM matched the full WAV prefix byte for byte. Five passage requests needed only three syntheses.

After installing the optional Playwright browsers, `node tests/long-wave.mjs` exercises temporary disk-backed profiles. Chrome 159, Firefox 162 and WebKit 27.2 each wrote an 89,280,044-byte, 31-minute synthetic WAV and retained it after canceling a replacement. The replay cache held 16,704,000 bytes. This checks file handling and audio metadata, not half an hour of continuous inference, power usage or listening. The checks caught a stale page indicator during import and WebKit writing extra bytes from the last partial block. Both were fixed and retested.

## PDF scanning and Indra Tiny weights

When a sentence continues onto the next PDF page, playback and audiobook export can read the two fragments together. This also works once adjacent scans have text. Each fragment keeps its own bookmark and read-along cue. The page turn uses an estimate based on the fragments' lengths, not word-level timing.

Use **Scan page** directly on a page without text, or **Aa → Scanned pages** for a page or range. Prefer the PDF's text layer when it reads well. Scanning loads Indra Tiny on demand. For a separate English-only alternative on one page (5,950,082 bytes), choose **Developer mode → Scan tools → Use Tesseract instead**. Retrying a line never downloads another engine.

For a range, choose at least two pages and confirm replacement of the reader's saved text. Both end pages are included. A blank result leaves that page unchanged. Cancel or press Escape before saving to discard the entire pending range. The PDF itself is never edited. On success, the reader saves one IndexedDB record, reindexes with Blood and remaps positions by page and passage offset, not by matching words.

The weights are learned numbers packaged with each ONNX computation graph. They are not executable Python, a dictionary of books, or a service. `build-tiny.mjs` fetches the following unmodified files from the [Apache-2.0 Tiny revision](https://huggingface.co/datalab-to/indra-tiny/tree/3ad0f39b22b21028792139f257a80986b51ea51b). A clean build needs internet for these files and the pinned runtime notices. Rebuilds reuse verified copies. SHA-256 pins cover the downloads. The build also emits integrity hashes for the entire lazy payload, checked by the worker adapter even on offline cache reads.

| File | Bytes | Input and output |
|---|---:|---|
| `orient.onnx` | 60,475 | A 768 px square ink thumbnail gives orientation probabilities. Only confident quarter turns are applied. |
| `det.onnx` | 114,083 | A page scaled to 1,024 px on the long side produces a text-band score and top/bottom distances at each half-resolution cell. |
| `rec.onnx` | 298,242 | Variable-width crops, 96 px high including surrounding context, produce token IDs, valid lengths and scores. |
| `meta.json` | 20,799 | Settings and the 1,697-token alphabet. This is metadata, not another model. |

The three graphs total **472,800 bytes**. The roughly 15.4 MB uncompressed payload is mostly ONNX Runtime Web's 14,848,852-byte WASM binary. `tiny.js` transfers verified bytes and page bitmaps to one module worker. `tiny-worker.js` uses the single-thread WASM backend, without Pyodide, NumPy, OpenCV, a GPU or another PDF renderer. It groups neighboring text cells into lines, estimates small skews from long lines, and runs similarly sized crops together in bounded batches. Greedy CTC decoding removes blank IDs and collapses adjacent repeats. A blank between repeated letters preserves both letters. Geometry heuristics join wrapped prose for narration. The same sessions serve single pages and ranges and are released after 60 seconds idle or on cancellation during inference.

If a detected line decodes to blank or scores below 50% mean token confidence, Tiny retries it **once** from the original image. It stretches the line horizontally by 2.5× (up to 4,096 pixels) and adjusts contrast using the central text band. To avoid reading amplified specks as text, the retry must score at least 80% and contain at least two letters or digits. These scores are heuristics, not accuracy guarantees.

**Optional Indra OCR fallback.** Under **Developer mode → Scan tools → Local scan recovery**, review the [license](src/indra-license.txt). If eligible for personal use, opt in and select `meta.json`, `rec.onnx`, `det.onnx` and `orient.onnx` together from the [pinned v1.2.0 checkpoint](https://huggingface.co/datalab-to/indra-ocr/tree/a04fa100e778192aa54d040a983983c6d3ee4ce5). `indra.js` checks names, exact sizes (6,014,631 bytes total) and SHA-256. The reader never downloads, uploads or persists those files. They stay in memory for this tab until deselected or reloaded. Only OCR text is saved.

The same WASM worker opens the full Latin graphs only when Tiny still has a rejected line or no text. It preserves accepted lines and retries rejected crops with the larger recognizer and a 4× stretch if needed. On a completely unreadable page it can redo orientation and detection from the original bitmap. Unresolved lines are omitted. It cannot catch confident misreadings or lines missed entirely on an otherwise readable page. No Python, Pyodide or hosted inference. Sparse sideways text can still fail.

This is a reader for printed, single-column Latin-script prose, not the full Indra pipeline. It does not load the learned layout/order or two table graphs. Expect mistakes with columns, tables, handwriting, non-Latin scripts, math, weak contrast, skew and hyphenated words. The 512-line safety limit aborts the range rather than saving a truncated page. Run `npm run build && npm test` to exercise the real weights, offline restart, corrupted cache, blank pages and aborts. The separate batch UI suite injects controlled results for interrupted jobs and storage failures.

Local comparison before line retries on Apple M4, Chrome 159, three fresh profiles per implementation, December 23, 2026. The two implementations used the same 24 rasters (9 scanned PDF pages, 2 digital PDF pages, 13 clean EPUB renders). Cold time includes one scan with assets served on loopback. Warm time is the median for the 9 scans only. Nine-page time sums one cold and eight warm scans per run, then takes the median. Memory is sampled peak added renderer RSS across the full run, including intermediate tensors, bitmaps and runtime memory. It is not the weight size.

| Tiny implementation | Cold | Warm scan | Estimated 9 scans | Gzip transfer | Added memory | EPUB word edits / 3,981 |
|---|---:|---:|---:|---:|---:|---:|
| Python-backed browser benchmark | 2.73 s | 383 ms | 5.76 s | 30.36 MB | 1,462 MiB | 7 |
| Direct ONNX Web worker | 0.66 s | 312 ms | 3.07 s | 4.23 MB | 510 MiB | 5 |

The PDF layers were not verified ground truth. On a separate 12-page public-domain scan set with reference transcriptions the direct worker made 29 normalized word edits out of 3,379, versus 28 for the Python-backed pipeline. The small differences do not establish a quality improvement. No book contents are part of the distribution.

With retries enabled, all 36 pages produced identical text to the previous worker across three runs. The nine scanned pages took a median 312 ms warm versus 306 ms in the matched baseline. In a separate synthetic test, both previously dropped lines of horizontally compressed print were restored exactly. Six other synthetic cases (faint, blurred, small, tinted paper, dark paper and reversed print) were unchanged.

## Accelerated preview, December 23, 2026

[Protected Vercel preview](https://max-reader-blood-6pbwgn55f-jose-sanchezs-projects-3e7a6ba8.vercel.app) · `dpl_8aaDbMnHCwME5Jzda5JzMhkPEqMc`. This is separate from the public beta.

**What takes time?** No inference runs during a static deployment. The warm local build took 0.49 s, `npm test` took 20.16 s, and the preview CLI took 25.95 s including a reported 3 s Vercel build. The first play downloads 65,051,089 bytes for Q8 and Reuben. In one slow Chrome profile the four public requests started within 1 ms of each other, 125 ms after the click. The transfer window lasted 55.03 s. Verification and storage of the last asset took 50 ms, worker startup 267 ms, first PCM 17 ms and worklet start another 5 ms. Total: 55.49 s. Restart was 21 ms in the same session or 288 ms after a cached reload. In separate fresh tests the local reader took 58.50 s and the live preview 7.20 s. Network conditions varied, so these are not deployment speedups. Saving a voice in advance avoids that transfer on first play.

**Raw inference.** Apple M4, Chrome 159, loopback files, Reuben reading the eight passages in chapter 1 separately after one warmup. One repeatable run below. Warm TTFA is median time to first PCM, not audible playback. RTF is generation seconds divided by output seconds. Lower is better. All outputs were finite, non-silent 24 kHz. The earlier three-run Q8 medians were 8.78× CPU and 54.10× WebGPU. This measures throughput, not audio quality, power or a guarantee on other devices.

| Backend | Load ms | Warm TTFA ms | Generated / audio s | RTF | × real time |
|---|---:|---:|---:|---:|---:|
| Q8 CPU, one thread | 169 | 20.8 | 4.023 / 35.20 | 0.1143 | 8.75 |
| Q8 CPU, two threads (lab only) | 151 | 13.3 | 2.563 / 35.20 | 0.0728 | 13.73 |
| Q8 CPU, three threads (lab only) | 156 | 11.4 | 2.196 / 35.20 | 0.0624 | 16.03 |
| Q4K CPU, one thread | 255 | 40.0 | 4.337 / 34.40 | 0.1261 | 7.93 |
| Q8 WebGPU | 245 | 5.8 | 0.681 / 35.44 | 0.0192 | 52.06 |

Even CPU playback had headroom at 2.5× here. WebGPU helps sustained synthesis and export, but startup can take longer. The old player waited for a passage to drain before starting the next synthesis. Four instrumented 1× transitions previously added 48, 48, 53 and 48 ms. With one-ahead buffering, each new worklet boundary landed exactly one prior clip length after the preceding start, adding zero samples in that run. Pauses generated by the voice itself remain. A 220 Hz test tone stayed within 2 Hz across the 21 tested speeds. No subjective listening study.

With fallback enabled, an offline paired run on the previous 12 reference pages and 24 local book rasters invoked full OCR on just one local page. It added one line, with unchanged text on the other 35. That line has no verified ground truth. Controlled tests recovered exact text from a condensed line, faint print and inverted faint print. This is not evidence of a general accuracy increase.

Run the optional comparisons from `web/` after building. `PUBLIC_31M` is the absolute directory used by `tests/bench.mjs` and `INDRA` is a private local folder with the four files above. The first benchmark attempt against plain `dist` lacked `wasm-threads`, intentionally not deployed. Use an isolated fixture for the experimental rows:

```sh
node tests/accelerated.mjs "$PUBLIC_31M" dist "$ZOEY_SAFETENSORS"
node tests/full-worker.mjs "$INDRA"
node tests/full-reader.mjs "$INDRA"
lab=$(mktemp -d)
mkdir -p "$lab/dist/vendor"
cp dist/core.js dist/core.wasm dist/sample.js "$lab/dist/"
cp -R dist/vendor/phonon "$lab/dist/vendor/"
cp -R node_modules/phonon-tts/wasm-threads "$lab/dist/vendor/phonon/"
script="$PWD/tests/inference.mjs"
(cd "$lab" && node "$script" "$PUBLIC_31M")
```

**Checks on this candidate:**

- `npm run check` reported seven passing Blood tests (cached), successful check and two upstream large-copy advisories. `blood test --seeds 0:128` ran 512 cases, excluding the three non-seeded tests covered by the regular suite. `npm run build` emitted 282,322 bytes with zero imports. Source, build and test syntax checks, `git diff --check`, and `npm audit --omit=dev` completed with zero reported vulnerabilities.
- `npm test` covered speech grouping, tempo, boundaries, cancellation, EPUB/PDF, offline updates, Tesseract, Tiny retries, default and range scans, and malformed full graphs. Initial panel ambiguity and short-clip buffering were fixed before the passing rerun. Additional real-model Chrome checks covered offline file validation and consent reset, fallback session reuse, GPU and CPU, simulated early/late GPU failures, warm voice switching, export and offline replay.
- Both `reader.mjs` and `beta.mjs` completed locally and on the preview in Chrome. Coverage included gated rejection, seek, Q8/Q4K, voice switching, WAV, sample, EPUB, Unicode PDF, outline, Tesseract, desktop and narrow viewport layout, offline reload/playback, cache clearing and no page or console errors. A separate live synthetic PDF smoke verified lazy Tiny, offline rescan and disabled-by-default fallback. Restricted model tests stayed offline. No physical phone, Firefox, WebKit, gated speech or production promotion in this release check.
- Audited 272 static files (38,819,564 bytes) and verified 234 shell and 10 lazy asset hashes. Only the three pinned Tiny ONNX graphs shipped. `vercel inspect` confirmed Ready/preview. Selected live shell, worker, license, PDF module, WASM and Tiny files matched the build. `/read/sample` served the shell, WASM and modules had correct types, `sw.js` used no-cache, no isolation headers were applied, and `/ocr/full/rec.onnx` returned 404.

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
