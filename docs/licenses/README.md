# Offline notice inputs

Run `python3 scripts/notices.py OUTPUT` with Python 3.9+ and the locked Mac
Cargo sources already cached. The output is UTF-8. Only that file needs to
ship. Cargo normal edges include procedural macros and may include code
optimized out of the executable. Build-only and dev-only edges are excluded.

Some crate archives omit workspace licensing files. The following supplemental
texts come from GitHub repositories at revisions recorded by Cargo in
`.cargo_vcs_info.json` (repository, commit, original file):

- MIT.txt and accesskit-chromium.txt: AccessKit/accesskit f3026222559c7f5f46d8f25cb7404de68eb149f0 LICENSE-MIT and LICENSE.chromium.
- dasp-MIT.txt: RustAudio/dasp 221b81038c528bf3fc364a8ab5cc4b2e52f7dbfc LICENSE-MIT.
- objc2.txt: madsmtm/objc2 d7d2fa23ceaa5e6096c923b081040e5d81b3b9df LICENSE.md (SDK context, not a replacement for each version's Cargo license declaration).
- profiling-MIT.txt: aclysma/profiling 8271551172eb6fa4cba47369aedd93790c623df9 LICENSE-MIT.
- pulp-MIT.txt: sarah-quinones/pulp 5eb07fd7b68edf0a5e19f71737d315f72a510295 LICENSE.
- spirv-Apache.txt: gfx-rs/rspirv 8afc3d0ac8e158128cd1410bb2e4b4c26ab11bb4 LICENSE.
- taffy-MIT.txt: DioxusLabs/taffy 0064bd54cbe38bf1d8bcd6ec6ab0704d45fb048a LICENSE.

MIT.txt is unbranded standard MIT text. It also matches xn's workspace
LICENSE-MIT and supplies terms for MIT-licensed packages without bundled
text (dispatch, mac, qppocr and objc2 families). Authors are credits, not
inferred copyright ownership. The cached cssparser MPL supplies selectors'
missing text. The OFL is read from Rune, with font credits from the embedded
TTF name tables and the Plex reserved name from IBM/plex LICENSE.txt.

Review these mappings and font metadata when updating dependencies. Scanning
source headers supplements, but cannot exhaustively identify, embedded works.
