#!/bin/bash
# Source from the repo root for both release builds and tests. Different
# remap flags make Cargo compile the entire dependency graph a second time.
SDKROOT=$(xcrun --sdk macosx --show-sdk-path)
export SDKROOT
# Some PATH wrappers write diagnostics during compiler feature probes. That
# disables source-path remapping in native dependencies such as aws-lc-sys.
CC=${CC:-$(xcrun --sdk macosx --find clang)}
CXX=${CXX:-$(xcrun --sdk macosx --find clang++)}
export CC CXX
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
