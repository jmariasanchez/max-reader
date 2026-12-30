# Max Reader 0.2.1 release decision

December 30, 2026. **Web reader and source distribution for Apple silicon.** Use the [web reader](https://max-reader-blood.vercel.app) on phones and desktop browsers. The Mac bundle in `target/release` is for local testing. An ad hoc signature does not establish publisher identity. The signing, notarization and hardware acceptance steps below remain open.

## What changed in 0.2.1

On a slow launch the web reader keeps **Reload reader** available until the library is ready. A failed or cancelled restore leaves the last book selected for the next launch. When resuming a device voice, the reader waits for the browser to report that speech has started before showing **Playing**. See the [mobile regression checks](../web/README.md#mobile-regression-checks).

The native app and dependency versions are unchanged from 0.2.0 apart from the app version number. After release, two Mac UI tests on `main` were updated to open Developer mode. [All 82 Mac tests passed locally](verification.md#mac-tests-on-main-after-021), including offline narration, export and scan search.

## Changes reviewed for 0.2.0

- [#1](https://github.com/jmariasanchez/max-reader/pull/1) separates formatting, tests, model checking and dependency auditing. Its original replacement TLC download also expired. The integrated script verifies a JAR from a specific upstream commit on every run. Closed [#2](https://github.com/jmariasanchez/max-reader/pull/2) had the same head.
- [#3](https://github.com/jmariasanchez/max-reader/pull/3) builds two PDF generators once for tests. Each test generates its own documents. The ordinary Blood suite exhausts all 64 asset routes and the Hegel case counts are unchanged.
- [#4](https://github.com/jmariasanchez/max-reader/pull/4) reuses hash-verified offline assets. The integrated reader keeps cancellable, single-read imports, checks downloaded bytes before creating a Blob, and rechecks persistent storage on Save. The [web measurements](../web/README.md#update-and-import-costs) include update traffic and missing or corrupt cache entries.
- The Rust lockfile updates `zbus`, `zbus_macros`, `zvariant` and `zvariant_utils`. The final audits reported zero vulnerabilities. Four unmaintained-crate warnings and two Blood copy-size advisories remain.

The [0.2.0 verification record](verification.md#mac-verification-for-020) documents the original test failures and independent checks of the controls. The release contains source, sample narration and an EPUB. No Mac executable, personal library, or voice weights are included.

## Earlier local preparation, December 22, 2026

- [x] **Dependency audit.** Upgraded `zip` from 8.6.0 to 9.10.0 with only the zlib-rs DEFLATE feature and handled fallible entry names. `cargo audit` dropped from eight advisories to zero known vulnerabilities. No advisories suppressed. The four unmaintained warnings remain: `paste` is a transitive compile-time procedural macro in the speech dependency graph. `zbus_names`, `zvariant` and `zvariant_derive` are not in the Apple silicon build. Recheck before tagging.
- [x] **Licensing.** Retained [MIT](../LICENSE) for the app and original art. Personal use describes the product, not a ban on commercial code reuse. Both [default voices and OCR](../README.md#models-and-privacy) are separate downloads. The optional noncommercial checkpoint stays user-supplied. The [notice generator](licenses/README.md) includes embedded fonts, locked package texts, attributions and exact MPL source locations. Review it with each dependency change.
- [x] **Repository preparation.** Initialized local Git on `main`, kept `Cargo.lock`, excluded build outputs, and added [contributor](../CONTRIBUTING.md) and [security](../SECURITY.md) policies. The [macOS workflow](../.github/workflows/macos.yml) uses read-only repository permissions, with asset and packaging checks separate from pull requests. It contains no signing step or secret requirement.
- [x] **Build and recovery.** Used a fresh Cargo cache and build directory on the same Apple silicon Mac. Verified the remapped executable, embedded notices, bundle, offline setup, large documents, interrupted model transfer, and failed writes. The local test ZIP and its SHA-256 sidecar are not for distribution.

## Public source

- [x] Verified the public repository `jmariasanchez/max-reader` and reviewed the source manifest. The release examples use original sample text, not personal books. No app bundle, model cache or private key is part of the source release.
- [x] Enabled and verified [private security reports](https://github.com/jmariasanchez/max-reader/security/advisories/new).
- Check the [hosted macOS workflow](https://github.com/jmariasanchez/max-reader/actions/workflows/macos.yml) for the exact revision before relying on runner results. Local CI lint and isolated builds are not a hosted run.

## Before offering a binary

- [ ] Run the [manual acceptance checks](manual-qa.md), including listening, VoiceOver, physical media controls, Bluetooth, sleep/wake, a representative multi-column scan and upgrading a retained library. Record the machine, build and results. No earlier public release is available for an actual upgrade test.
- [ ] Install a valid Developer ID Application signing identity and configure a stored notarytool profile on the release Mac. Follow [distribution](distribution.md) using reviewed source. No usable Developer ID Application identity was available here. No Apple submission was made.
- [ ] Verify a downloaded copy of the **notarized** archive on another Mac via normal Gatekeeper checks. Publish only the approved versioned ZIP and SHA-256 checksum. Never ask users to disable Gatekeeper.

## Preview limitations

English speech only. Check numbers, abbreviations and names by ear. PDF pages with embedded text bypass OCR, so mixed pages can omit image text. Reading order can be wrong on columns and tables. EPUB chapters must be UTF-8 and within the [document limits](../README.md#large-files). Library metadata is local and unencrypted. Force-quitting during a download can leave a temporary cache file, but it is not used as a completed model. See [model and privacy details](../README.md#models-and-privacy).
