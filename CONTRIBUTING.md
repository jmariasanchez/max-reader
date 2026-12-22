# Contributing to Max Reader

Keep this a Mac-first, local reader. No account, telemetry, required companion process or cloud inference. Use original sample text and synthetic test files. Do not contribute books, caches, trained weights, generated audio, signing credentials or personal paths.

Use the [pinned build](README.md#start) on Apple silicon. For an issue, include the revision, macOS version, file type, reproduction and expected behavior. Follow [SECURITY.md](SECURITY.md) for private reports.

Before proposing a change, run these checks from the repository root with a JDK available:

```sh
cargo fmt --all --check
cargo clippy --locked --all-targets -- -D warnings
HEGEL_SEED=20261222 HEGEL_TEST_CASES=1000 cargo test --locked --lib --bin max-reader --test transport --test beta
scripts/check-tla.sh
cargo audit
```

Install `cargo-audit` separately (`cargo install cargo-audit --version 0.22.2 --locked`). The focused tests above don't require model weights or an audio device. Use the [full release checks](README.md#verification) when changing speech, OCR or exports. Include a regression test and explain any changes to bounded assumptions in `spec/`. Review dependency features, lockfile changes and [notice inputs](docs/licenses/README.md) when upgrading packages. Contributions to the project are under its MIT license.
