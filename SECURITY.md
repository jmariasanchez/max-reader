# Security policy

Max Reader is a source preview. Security fixes initially target the current source, not older local bundles.

## Private reports

On the official repository, use **Security → Report a vulnerability**. If that control isn't available, request a private contact from the maintainer without disclosing the vulnerability. Do not attach a sensitive book, proof of concept, crash dump or library file to a public issue.

Include the source revision, macOS version, architecture, impact, steps and whether offline mode was enabled. Prefer a small, original synthetic fixture. Strip personal paths, titles, private documents, tokens and model files. Allow time to reproduce and coordinate a fix before public disclosure.

## Trust boundaries

- Treat documents as untrusted. The reader uses PDFKit and a ZIP/HTML parser inside the app process. It is not a sandbox for malicious files. Per-entry limits are not a bound on total CPU or memory.
- The release bundle includes no model weights. Only verified open assets should be downloaded. Optional model directories must come from a trusted source. See [model handling](README.md#models-and-privacy).
- The library contains local filenames and reading activity in plain text. Exports contain speech derived from book contents. Protect these like the source books.
- Build only reviewed source. Local ad hoc signatures are not a publisher identity. Never disable Gatekeeper to run an untrusted download.
