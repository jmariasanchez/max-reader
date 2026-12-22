#!/bin/bash
# Keep private build-machine paths out of distributable app binaries.
set -euo pipefail
cd "$(dirname "$0")/.."
SDKROOT=$(xcrun --sdk macosx --show-sdk-path)
export SDKROOT
export LIBRARY_PATH="$SDKROOT/usr/lib${LIBRARY_PATH:+:$LIBRARY_PATH}"
target=${CARGO_TARGET_DIR:-target}
if [[ $target != /* ]]; then target="$PWD/$target"; fi
export CARGO_TARGET_DIR="$target"
if [[ -n ${RUSTFLAGS:-} || -n ${CARGO_ENCODED_RUSTFLAGS:-} ]]; then
    echo 'Unset RUSTFLAGS and CARGO_ENCODED_RUSTFLAGS for a release build.' >&2
    exit 1
fi
flags=("--remap-path-prefix=$HOME=/build/home"
       "--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/build/cargo"
       "--remap-path-prefix=$PWD=/build/max-reader"
       "--remap-path-prefix=$target=/build/target")
CARGO_ENCODED_RUSTFLAGS=$(IFS=$'\037'; echo "${flags[*]}")
export CARGO_ENCODED_RUSTFLAGS
cargo build --release --locked --bin max-reader
python3 - "$target/release/max-reader" <<'PY'
import os, pathlib, sys
binary = pathlib.Path(sys.argv[1])
data = binary.read_bytes()
for path in (os.path.expanduser('~'), os.getcwd(), os.environ['CARGO_TARGET_DIR'], '/Users/'):
    if os.fsencode(path) in data:
        sys.exit('Release executable still contains build paths. Do not distribute.')
print('Application binary passed the build path check.')
PY
