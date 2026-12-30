# Verification for 0.2.1

The [web checks](../web/README.md#mobile-regression-checks) cover startup, storage and playback. Chrome, WebKit and Firefox kept the reader controls hidden during a delayed IndexedDB write. After both a failed download and a cancelled restore, reloading opened the original EPUB at its bookmarked passage. A second tab blocked a save. Both manual and timed recovery preserved the original book selection and left no partially saved file.

With voice storage blocked, the reader offered a retry without requesting any remote voice files. Each browser also started its local voice, paused, resumed, sought and stopped with the network disabled and no downloaded speech model. These checks observed browser speech events. They cannot confirm speaker or Bluetooth output.

The native app and dependencies in 0.2.1 match 0.2.0 apart from the app version number.

## Mac tests on main after 0.2.1

The [0.2.1 Actions run](https://github.com/jmariasanchez/max-reader/actions/runs/52806792386/job/163457994354) reached the offline tests after preparing the models. Two tests tried to find voice and scan preparation in **Choose voice**. Both now open **Developer mode**. The export test also reopens that panel after turning the page and checks the saved WAV for a non-silent signal. The scan test still requires explicit opt-in and verifies the return to the original page.

On December 30, 2026, the full local release suite on Apple silicon reported **82 passed, 0 failed, 0 ignored** with `--no-fail-fast -- --include-ignored`. All eight Hegel properties passed 20,000 cases each with seed `20261222`. The packaged app prepared voices and OCR in an empty cache and verified them again offline. The test changes leave the app and the published 0.2.1 archive unchanged.

## Mac verification for 0.2.0

December 30, 2026 on Apple silicon, macOS 27.3.1, Xcode 27.2, Rust 1.99.1. These results are local. The [web record](../web/README.md#mobile-regression-checks) covers mobile playback.

- The model-free CI command reported 58 passes with 13 model or hardware cases ignored by default. The full release run with `--no-fail-fast -- --include-ignored` reported **80 passes, 2 failures, 0 ignored**. All eight Hegel properties ran 20,000 cases each with seed 20261222.
- `verify_voices_and_export_while_navigating` and `scan_search_requires_opt_in_and_returns_to_source` look for `prepare` and `prepare-scans` under Choose voice. Those actions moved to Developer mode. The failures occur before model processing. The navigation test for direct export also checks that scan preparation stays out of Choose voice.
- Independent Rune scripts exercised the packaged app's current controls. Both voices and the scan models verified offline. A chapter export finished while reading the next chapter and produced 35.2 seconds of non-silent 24 kHz mono WAV. Cancelling a separate export left no output. A generated 2,000-page PDF gave zero matches for “library” before enabling scan search and two matches after enabling it. Opening the second match reached page 3 and returning restored page 1.
- Formatting, Clippy with warnings denied, Objective-C syntax, shell syntax, the locked release build, packaging, signature and distribution preflight completed. A PATH compiler wrapper initially prevented path remapping. Selecting Apple Clang by default cleared the binary path check. The five Mac gallery renders matched the tracked images byte for byte.
- Fresh, cached and explicitly supplied TLC runs found 1,141 distinct transport states and 240 publication states, with no errors. An incorrect JAR was rejected. A comparison run with upstream revision `52a6ba2` gave identical counts and depths.
- `scripts/listening-kit.py` generated the matching EPUB and the two 24 kHz mono AAC samples offline. The hardware output test mutes its own stream. Physical speakers, Bluetooth routing, VoiceOver and notarization still need separate acceptance.

## Mac verification, December 22, 2026

Apple M4, local ad hoc release build. See the [build and test commands](../README.md#verification). No personal books or library records were used as fixtures.

## Reproduce the gallery

After [building](../README.md#start), run these commands from the project root. Rune renders the app's sample views without photographing the desktop. The voice panel reflects the local cache. The listening kit uses a separate two-chapter EPUB created by the script and produces both tracks without playing them.

```sh
bin='target/release/Max Reader.app/Contents/MacOS/max-reader'
out=$(mktemp -d)
"$bin" prepare
"$bin" --snap "$out/reader.png" --size 1100x790 --scale 2
for scene in dark voices contents audiobook; do
  "$bin" --snap "$out/$scene.png" --scene "$scene" --size 860x650 --scale 2
done
python3 scripts/listening-kit.py "$out/listening-kit"
echo "$out"
```

In a separate live AppKit test, an isolated library from an earlier development build survived two launches of the release candidate byte for byte. Native Accessibility actions verified the saved bookmark, chapter and passage, pin, voice, offline lock, search field and audiobook controls. This was not a spoken VoiceOver test.

## Release checks

- `cargo fmt --all --check` and `cargo clippy --locked --all-targets -- -D warnings` passed. Native bridges passed `/usr/bin/clang -Wall -Wextra -Werror -fsyntax-only -fobjc-arc src/media/native.m src/pdf/native.m src/speech/aac.m`. Use Xcode's Clang here because a Nix wrapper injects unused linker flags. `bash -n` passed for each shell script.
- All 67 release tests passed with `--include-ignored`: 23 library, 31 desktop, 4 audiobook, 4 beta, 3 CLI and 2 transport. Eight Hegel properties each passed 20,000 examples with seed `20261222`. This counts 160,000 generated examples, not 160,000 independent application sessions.
- [TLC](../spec/README.md) generated 30,882 transport states (1,141 distinct) and 794 export publication states (240 distinct) with no errors under the configured bounds. This is not a proof of the app, media framework, or audio delivery.
- Packaging passed `plutil` and `codesign --verify --strict --deep`. Inspected Rune snapshots of the reader, dark mode, voice setup, audiobook settings, contents and shelf, including the 650 × 510 minimum window. The build is not notarized.

## Source preview and release packaging

- `cargo audit` reported zero known vulnerabilities and four maintenance warnings after the ZIP upgrade. Checked `cargo tree` for Apple silicon and ZIP features. `actionlint` checked the macOS workflow, ShellCheck checked the build, packaging and distribution scripts, and Gitleaks found no leaks in the source candidate. These checks are not a security guarantee or a hosted CI run.
- Tested ZIP 9.10 with valid, truncated, oversized and invalid UTF-8 inputs. The reader rejected bad entries while retaining access to later valid chapters. Rune accessibility tests checked named clickable controls and dispatched actions against AccessKit, plus keyboard navigation at minimum size. A focused search box previously swallowed Escape. The active panel now handles it before field blur. These checks are not an actual VoiceOver session.
- A cold, network-denied rehearsal exposed a race between an immediate export cancellation and a fast download failure. The app now waits for confirmation before starting GUI exports with a missing open voice. All 47 default cases in the four pull-request test binaries then ran under `sandbox-exec` with outbound networking denied, each binary using a fresh home. No model cache directories appeared. The additional 13 ignored cases in these binaries ran in the full release suite above, along with seven separate CLI/audiobook cases.
- Built from copied source with a fresh Cargo home and target on macOS 27.2.1, then rebuilt the final fixes offline with that cache. Two Cargo caches produced identical 765,985-byte notices for 393 packages, including five MPL source links and embedded font terms. Scanned for build paths, checked `otool -L` for non-system libraries, validated bundle metadata and signature, verified SHA-256 and extracted the private ZIP. Rechecked the restored app with strict deep signature verification, offline preparation and both large extractions. The [listening kit](manual-qa.md) yielded 24.67 seconds for Reuben and 24.35 for Zoey, both mono 24 kHz AAC. No listening judgment was made.
- With an isolated home, interrupted the CLI during a real weights transfer. Offline setup correctly rejected the incomplete cache. Online setup recovered, then offline verification and an offline two-scan Zoey export succeeded (4.35 seconds). A forced termination left an unused temporary cache file. A 32 KiB process file-size limit forced WAV and M4A write errors without filling the disk. Neither left any output. These are not power-loss or full-volume simulations.
- Local distribution preflight accepted the final app and refused a submission request without credentials. Simulated signing and notarization tested control flow, not Apple's service. See [remaining release gates](release-readiness.md).

## Workflow checks

- The signed executable completed `--offline prepare` with cached voices and OCR. CLI subprocesses using an empty temporary home refused to download missing voice or OCR assets under `--offline`.
- `--offline extract` produced 1,250,251 lines for a generated 107,719,146-byte, 1,250-chapter EPUB, and 2,000 lines for the generated PDF in `tests/pdf_fixture.m`. Page 2 and page 3 both yielded “Welcome to the library” from pixels. The reader search returned zero matches for “library” without scans and two when enabled. The nested outline test uses `tests/pdf_outline.m`.
- Exported the last chapter via `--offline export` with voice 2 at 1.25×. `afinfo` reported mono 24 kHz, signed 16-bit PCM. Tests also checked both voices for non-silent audio, no overwrites, cancellation cleanup and navigating while a different section is being exported.
- The playback tests drain a software sink and separately drive a zero-volume CoreAudio sink. They do not measure pronunciation, perceived quality, or hardware hot-plug behavior. System media command mapping was exercised without sending real media keys. Gated voice synthesis was not tested.
- The Rune suite filtered and pinned the 5,000th external entry with 10,000 synthetic bookmarks in the library, and sought to the end of a 10,001-passage chapter without mounting every row. The stress harness uses its own temporary JSON library.
- [Browser checks](browser-check.md) reproduced the line recognition result in isolated Chrome for both PP-OCRv6 Tiny and SumoOCR tiny. Only PP-OCRv6 Tiny is used in the desktop reader.

## Audiobook and library measurements

- The signed app exported the complete 2,000-page PDF offline, including both scans. This is a **short-text fixture**: every other page contains only “Chapter N”. At 1× with Reuben it took 265.19 seconds and 527,843,328 bytes maximum RSS. The 46,093,097-byte M4A decoded to 138,018,480 mono frames at 24 kHz (95 minutes 50.77 seconds). `afconvert` and `afinfo` confirmed matching durations. Ten-second samples near the start, middle and end were non-silent. This is not a timing estimate for 2,000 pages of prose or a listening-quality assessment.
- Also exported pages 1–4 with Zoey at 1.25× and the final chapter of the large EPUB with Reuben. After the library write optimization, the repackaged app verified its offline assets and exported just scans 2–3. The compact audiobook screenshot was byte-identical across builds.
- In three real two-process races for the same new filename, both encoders reached finalization. One save succeeded and one reported a conflict each time, with one decodable output and no temporary files left. A regression test initially caught a temporary file retained by a returned error. Both audio formats now release that file before returning. The test also cancels after synthesis and checks that no output remains.
- `cargo test --release --locked --bin max-reader large_library_progress -- --nocapture` timed five saves of a 946,744-byte library with 5,000 entries and 10,000 bookmarks. Median time decreased from 1,018 ms to 1.10 ms with buffered JSON writes (2.25 ms in the parallel suite). A rejected oversized save preserved the previous positions and bookmarks. These are local measurements, not a latency guarantee.

## Endurance

The buffered build completed 1,000 unpaced cycles in 41.5 seconds. Sampled process RSS was 49,360 KiB after the first cycle, 54,432 KiB at cycle 724 and 54,608 KiB at cycle 1,000. These samples are not a peak or a guarantee against leaks.

The eight-hour software playback test passed (`target/overnight.log`): 4,972 passages, 513,220,102 frames and 28,803.2 seconds on the test clock. It started at 00:15:28 UTC and exited with status 0 at 08:42:36 UTC on December 22, 2026. The test clock measured about 27 minutes less than wall time. The run used the playback engine built before the later search, export and interface additions. It checked both open voices across six speeds with a pause and resume per passage, not physical speaker output.

The eight-hour library test passed (`target/library-soak.log`): 2,856 paced cycles in 28,804.1 seconds on the test clock. Sampled RSS was 48,960 KiB at cycle 1 and 48,704 KiB at cycle 2,856. The run started at 00:39:57 UTC and exited with status 0 at 09:12:16 UTC on December 22, 2026. It predates the compact view, list virtualization and buffered save changes. To stress the current build without waiting between document switches, run `MAX_READER_LIBRARY_ITERATIONS=1000 scripts/soak-library.sh`.
