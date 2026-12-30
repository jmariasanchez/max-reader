# Max Reader

Read PDFs and EPUBs on your phone or Mac. Follow the highlighted passage as you listen, bookmark a page, or export an audiobook. Your books stay on your device. Try *The Night Ferry*, an original short story included with the reader.

[**Open Max Reader**](https://max-reader-blood.vercel.app) · [Build on Apple silicon](#start) · [Listen to samples](#see-and-hear-it) · [Release notes](https://github.com/jmariasanchez/max-reader/releases/tag/v0.2.1) · [Test results](docs/verification.md)

<p align="center">
  <img src="docs/reader.png" width="73%" alt="The Night Ferry in the Mac reader">
  <img src="docs/screenshots/phone.png" width="24%" alt="The web reader on a phone with the first passage highlighted and playback controls at the bottom">
</p>

**On a phone**, tap **Open book** or play the sample. The first use of Reuben downloads about 65 MB. Tap the narrator for **Test sound**, **Offline voices**, or **Use device voice** when a local voice is available. The web reader uses CPU speech on phones. See [mobile playback and offline storage](web/README.md).

**On a Mac**, the native [Rune](https://github.com/anomalyco/rune) app runs document, speech and scan processing locally. It exports M4A audiobooks. The web reader exports WAV files. Neither requires an account.

## See and hear it

Compare the same short story, *River Bell*, narrated offline at 1×. These are complete, unedited M4A exports from the app. The text includes dates, prices and abbreviations so you can hear how each voice handles them.

**[Reuben · UK · 24.67 s](https://github.com/jmariasanchez/max-reader/releases/download/v0.2.1/reuben.m4a)** · **[Zoey · US · 24.35 s](https://github.com/jmariasanchez/max-reader/releases/download/v0.2.1/zoey.m4a)** · [Download the matching EPUB](https://github.com/jmariasanchez/max-reader/releases/download/v0.2.1/river-bell.epub)

| Read in dark mode | Choose a reading voice |
| :--- | :--- |
| ![Dark reader with a highlighted passage](docs/screenshots/dark.png) | ![Reuben and Zoey with voice preview controls](docs/screenshots/voices.png) |
| **Search or jump to a chapter** | **Save a book or a chapter range** |
| ![Search field and three chapters of The Night Ferry](docs/screenshots/contents.png) | ![Audiobook export set to chapters 1 through 3](docs/screenshots/audiobook.png) |

The Mac screenshots are [reproducible renders](docs/verification.md#reproduce-the-gallery) of the Rune views. The phone screenshot shows the web reader in a 390 × 844 touch viewport.

## Start

If already built, run `open "target/release/Max Reader.app"` from the project root. You can also move the app bundle to Applications. It is ad hoc signed for local use, not notarized.

Version 0.2.1 is a **source release**. For a fresh build on Apple silicon, install Xcode Command Line Tools, Python 3.9+ and Rust via rustup. The toolchain, Rune revision and Cargo dependency versions are pinned. The initial build needs Internet access. Tested locally on macOS 27.3.1.

```sh
git clone --branch v0.2.1 --depth 1 https://github.com/jmariasanchez/max-reader.git
cd max-reader
```

From the source directory:

```sh
export SDKROOT="$(xcrun --show-sdk-path)"
export LIBRARY_PATH="$SDKROOT/usr/lib${LIBRARY_PATH:+:$LIBRARY_PATH}"
cargo fetch --locked --target aarch64-apple-darwin
scripts/build-macos.sh
scripts/package-macos.sh
scripts/distribute-macos.sh --preflight
open "target/release/Max Reader.app"
```

The SDK paths help when a Nix wrapper hides Apple's `libiconv`. The build remaps private paths and packaging generates `Contents/Resources/ThirdPartyNotices.txt` from locked local sources. The bundle registers as an alternate viewer, not the default. Repackaging preserves an existing bundle under `target/release/.package.*/previous.app`. See [release status](docs/release-readiness.md) and [distribution](docs/distribution.md) before sharing a build.

## Read and listen

- Drop one book, use **Open book** (⌘O), or choose Max Reader from Finder's Open With. Files stay in place. Reopen the app to pick up at the last saved passage.
- Click a passage or its position on the progress bar. Press **Play** (⌘Return or Space outside a text field). The highlight follows passages, not individual words. Narration continues across sections. Esc closes a panel or stops playback.
- Use ⌘[ and ⌘] for passages. Use **Previous** and **Next** beside Play (⇧← and ⇧→) to turn a page or chapter without scrolling, or type its number and press Return. Page turns and narration skip blank sections and individual failed scans. Enter a page number to inspect or retry it. ⌘F finds the next matching passage within the current section. ⌘B toggles a bookmark. The sidebar lists saved positions for the current book.
- **Library** (⌘L) searches your library by title or path. Pin favorites, locate a moved file without losing bookmarks, or confirm **Forget** to remove its metadata only. The sidebar shows the eight most recent entries.
- Choose a voice with the waveform button. The play buttons beside speakers audition the same line, pausing narration without moving your place. The lower + and − change speed from 0.5× to 2.5×. Click the rate to reset it. Changing voice or speed restarts the current passage. The timer cycles 15, 30, 60 minutes and off. Time left estimates the current page or chapter from the start of the highlighted passage at 155 words/minute adjusted for speed.
- **Export audiobook** (⌘E) goes straight to saving the whole book as one compact M4A. For a chapter, page, custom range or uncompressed WAV of the current section, open **Developer mode** (⌘U).
- Both exports use the selected voice and speed and require a new filename. If the selected open voice is missing and downloads are allowed, choose **Download & export** or cancel before the transfer starts. Keep the source available. You can continue reading, switch books or cancel in the progress strip. Empty sections are skipped. An unreadable section stops the audiobook without publishing a partial file.
- While playing or paused, the app accepts macOS media play, pause, toggle, previous and next commands when routed to it. It publishes only the generic title “Max Reader” and playback rate. Routing depends on macOS and other players.
- The sidebar starts closed. Open it with the top-left button to see recent books and bookmarks. Use **Aa** for text size (⌘+ and ⌘−) and the sun or moon for light and dark themes.

### Finding your place

Open **Contents** (⌘T) to browse EPUB chapters, PDF outline destinations or a virtualized page list when there is no outline. PDF outline traversal stops at 32 levels or 4,096 nodes. **Search** runs across the book on a separate worker. By default it skips image-only PDF pages. Select **Include scans with OCR** for slower, local recognition. The reader still recognizes scans as you open them.

Search compares lowercase text with normalized spaces, including phrases that span passage breaks in the same section. Use up to 512 UTF-8 bytes. Results list the first 500 matching passages, not every occurrence. Empty or unreadable sections are counted. Stop or replace a search at any time. In-progress native page processing may finish before the next search starts. Missing OCR models stop a scan search rather than retrying a download per page.

Select a result, a bookmark or a heading to jump. **Jump back** (⌘J) returns to the previous position. **Results** (⌘G) reopens the matches already found without rescanning. Leaving a search stops further work. Opening Contents again or switching books clears results.

## Models and privacy

The speech budget is **under 60 million parameters**, not a 60 MB download cap. No model weights are bundled. Only missing or invalid open model assets require a connection. The app downloads pinned files from Hugging Face and checks SHA-256. Neither books nor text are sent to a speech or OCR service. Before going offline, open **Developer mode** and download or verify both voices and the PDF scan models, or run `target/release/max-reader prepare`. Cached indicators check sizes only. Verification checks hashes and loads each model.

Select **Go offline** in Developer mode to prevent new model downloads. This preference persists in the GUI. Transfers already in progress may finish. CLI subcommands do not read GUI settings: use `--offline` to require local assets. Starting the GUI with `--offline` locks that session to cached models without changing your saved preference.

| Purpose | Choice | First use |
| --- | --- | --- |
| English narration | Gradium [Phonon 31M](https://huggingface.co/gradium/phonon-31m-en), [Reuben (UK) and Zoey (US)](https://huggingface.co/gradium/phonon-voices), Apache-2.0 | About 65 MB for the shared Q8 model, tokenizer and first voice. Each additional embedding is about 256 KB. |
| PDF text | macOS PDFKit | No model or download for pages with text. |
| Image-only PDF pages | [PP-OCRv6 Tiny](docs/ocr.md), roughly 1.5M parameters | About 6.3 MB, loaded only when needed. [Browser feasibility check](docs/browser-check.md) is separate from the Mac app. |

Like Vox, the app runs [ptts](https://github.com/gradium-ai/xn-ptts) locally and streams 24 kHz mono speech. It looks for exact matching files in `~/Library/Caches/max-reader/gradium/` and `~/Library/Caches/vox/gradium/`, writing only to its own cache. The publisher's 31M figure excludes the codec. The pinned GGUF contains about 41.1M tensor elements including codec. Numbers, abbreviations and non-English text can sound unnatural.

`~/Library/Application Support/max-reader/library.json` contains paths, titles, progress, bookmarks and settings, not extracted pages or synthesized audio. It is ordinary local JSON, not encrypted. Scans are processed in memory. Model caches under `~/Library/Caches` may be reclaimed by macOS.

### Optional personal voices

The two default voices require no login. Nine additional voices require the separate **gated, noncommercial** [Phonon 4.5M nine-voice checkpoint](https://huggingface.co/gradium/phonon-4.5m-en-9voices) (CC BY-NC 4.0). This is not part of the open default model set. If you have accepted its terms, obtain `config.json`, `tokenizer.json` and `model.q8.gguf` from revision `36894c6cb669fb9ee6cd6c733a019f0263dd7962`. Use a trusted folder. The app checks file sizes and hashes the tokenizer and weights, not the local config. It never requests gated files.

```sh
MAX_READER_MODEL_DIR="/path/to/checkpoint" target/release/max-reader
```

`VOX_MODEL_DIR` is a fallback. Finder launches may not inherit shell variables. The optional model's availability and rejection of bad files were tested, not its licensed audio.

## Large files

A document worker keeps one open book and coalesces superseded requests. EPUB reading indexes the ZIP directory and spine, then inflates the requested HTML item. PDFKit extracts a page at a time. The transcript, contents, search results, library cards and bookmarks build visible rows on demand. Short passages (at most 180 UTF-8 bytes each) feed a bounded audio queue. Seeking cancels stale audio. The CLI streams extraction by section.

For PDFs, narration can join the last passage on one page to a lowercase continuation on the next, including recognized scans. The voice reads the pair together. The page turn is estimated from the two fragments' lengths because the voice does not provide word timings. Jumps, bookmarks and single-page exports still use the original page boundaries.

- This is a reflowed text reader, not a facsimile viewer. No DRM bypass, EPUB scripting, web content, page images in the transcript or reconstruction of complex tables. EPUB chapters must be UTF-8 HTML/XHTML, at most 32 MiB each, with bounded markup depth and complexity. A section is limited to 500,000 passages. Chapters correspond to readable linear spine items, not every TOC fragment.
- Locked PDFs must be unlocked separately. The reader includes visible text and choice fields, excluding passwords and hidden fields. Pages with readable text or a completely white image bypass OCR. See [scan handling and model selection](docs/ocr.md). A damaged chapter or unavailable scan engine can stop narration. Try again or navigate to another section.
- On the development Mac, the signed executable streamed a generated 1,250-chapter, 107,719,146-byte EPUB and a 2,000-page PDF with two scanned pages to completion. `/usr/bin/time -l` measured 14,467,072 and 139,264,000 bytes of peak RSS respectively for `--offline extract`. These are fixture measurements, not memory guarantees for arbitrary files or the GUI. The [verification notes](docs/verification.md) describe the fixtures and remaining test gaps.

## Command line

```sh
bin=target/release/max-reader
"$bin" voices
"$bin" prepare                     # both voices and OCR
"$bin" prepare --voices-only
"$bin" prepare --ocr-only
"$bin" --offline prepare           # check without downloading
"$bin" "my book.epub"
"$bin" extract book.pdf -s 42
"$bin" extract book.epub > book.txt
"$bin" export book.epub chapter.wav -s 2 -v 2 --speed 1.25
"$bin" --offline audiobook book.epub book.m4a
"$bin" --offline audiobook book.pdf pages.m4a --from 7 --to 25 -v 2 --speed 1.25
```

Sections and voice numbers start at 1. `extract` without `-s` reads the entire book. `export` streams one section (default 1) passage by passage into a new mono 24 kHz, 16-bit PCM WAV, never overwriting an existing file. It does not play sound. Allow about 173 MB per hour. The RIFF size limit is just under 4 GiB of samples.

`audiobook` defaults to the first through last section. Omit `--to` to continue to the end. It runs OCR on scanned PDF pages and streams 24 kHz mono AAC through macOS AudioToolbox with a target of 64 kbps (roughly 29 MB per hour). It uses no intermediate WAV. The file is continuous, not a chapter-indexed M4B. It inserts a short pause between sections except where a sentence continues across two selected PDF pages.

## Verification

Run `target/release/max-reader prepare` first. The offline audiobook tests expect both open voices to be cached.

```sh
cargo fmt --all --check
cargo clippy --locked --all-targets -- -D warnings
HEGEL_SEED=20261222 HEGEL_TEST_CASES=20000 HEGEL_STATISTICS=1 \
  cargo test --release --locked -- --include-ignored --nocapture
scripts/check-tla.sh
```

[Hegel](https://hegel.dev/) generates transport command sequences, EPUB paths, Unicode passage and search inputs, export ranges and playback time estimates. The full suite also exercises real scans, open voice WAVs, decoded AAC, late save conflicts, a silent audio consumer, muted device output, Rune controls, long virtualized chapters and recovery from errors. It needs cached voices, cached or downloadable scan assets and a working macOS audio output. Normal `cargo test --locked` omits hardware output but still runs the offline audiobook tests. [TLA+ and TLC](spec/README.md) require Java and check bounded transport and file publication safety, not liveness, audio quality or full implementation equivalence.

For a silent eight-hour soak, run `scripts/overnight.sh >>target/overnight.log 2>&1` after building. It repeatedly narrates the sample with both open voices at six speeds, pauses and resumes each queue, and checks that samples are finite and non-silent. It uses no speakers, retains no WAVs and prevents idle system sleep only for the duration of the test. Set `MAX_READER_SOAK_SECONDS=120` for a shorter run. Inspect progress with `tail target/overnight.log`.

For a separate eight-hour library run use `scripts/soak-library.sh >>target/library-soak.log 2>&1`. The test switches between a temporary 2,000-page PDF and a 10,001-passage EPUB, supersedes searches and loads, and checks persisted bookmarks, positions, and visible element counts. It logs process RSS and uses neither your library nor audio hardware. It pauses 10 seconds between cycles by default. `MAX_READER_LIBRARY_ITERATIONS=1000 scripts/soak-library.sh` stress-tests the same flow without pacing.

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Manual listening and VoiceOver checks](docs/manual-qa.md) · [License inputs](docs/licenses/README.md)

Max Reader source and original artwork: [MIT](LICENSE). This is a personal, independent reader, not an ElevenLabs product. The code license allows commercial reuse. Third-party software and model assets retain their respective licenses, including the separate restrictions on optional noncommercial voices.
