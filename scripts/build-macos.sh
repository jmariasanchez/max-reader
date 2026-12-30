#!/bin/bash
# Keep private build-machine paths out of distributable app binaries.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/macos-build-env.sh
cargo build --release --locked --bin max-reader
python3 - "$CARGO_TARGET_DIR/release/max-reader" <<'PY'
import os, pathlib, sys
binary = pathlib.Path(sys.argv[1])
data = binary.read_bytes()
for path in (os.path.expanduser('~'), os.getcwd(), os.environ['CARGO_TARGET_DIR'], '/Users/'):
    if os.fsencode(path) in data:
        sys.exit('Release executable still contains build paths. Do not distribute.')
print('Application binary passed the build path check.')
PY
