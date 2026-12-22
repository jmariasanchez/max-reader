# Local macOS distribution

Only use a trusted checkout and a locally built, reviewed `target/release/Max Reader.app`. An ad hoc signature checks integrity, not provenance. Never run this on third-party artifacts or untrusted changes. The script does not build, install credentials, change security settings, publish a release or upload publicly.

```sh
scripts/distribute-macos.sh --preflight
```

No arguments also runs this read-only check. It checks the expected bundle ID and executable, numeric version, arm64 architecture, nonempty `Contents/Resources/ThirdPartyNotices.txt`, absence of private build paths, links or special files and a valid ad hoc signature. It does not check credentials or contact the notary service. Use the [release build commands](../README.md#start) rather than packaging an ordinary development build.

## Explicit submission to Apple

Use macOS with Xcode tools, a valid Developer ID Application certificate with its private key in your keychain and an existing `notarytool` keychain profile. Select the certificate's 40-digit SHA-1 fingerprint from `security find-identity -v -p codesigning`. The profile name must start with a letter, digit or underscore and contain only those characters or `.`, `@`, `-`. Never pass passwords or private keys.

```sh
scripts/distribute-macos.sh --submit --identity "$MAX_READER_SIGN_IDENTITY" --profile "$MAX_READER_NOTARY_PROFILE"
```

If both variables are exported, `scripts/distribute-macos.sh --submit` suffices. Flags override environment values. Only `--submit` enables signing and sending the signed ZIP to Apple. The script uses a private copy under `target/`, hardened runtime and a secure timestamp. It requires Apple's `Accepted` result, staples the app, then extracts the final archive to check the signature, ticket and Gatekeeper assessment.

On success, `target/dist/Max-Reader-<version>-arm64.zip` and its `.zip.sha256` sidecar are ready for review. The current notices cover Apple silicon only. From `target/dist`, verify with `shasum -a 256 -c Max-Reader-<version>-arm64.zip.sha256` using the actual filename.

Existing outputs are never replaced. Treat any nonzero exit as a failed run, even if a partial pair exists. Private staging directories are retained for diagnostics, including the submission ZIP and notary response when available. Final files are hard-linked to staged outputs, so treat both as immutable. Allow space for two app copies and two ZIPs per attempt. Never distribute the unstapled submission ZIP.
