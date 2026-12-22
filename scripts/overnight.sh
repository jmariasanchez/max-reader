#!/bin/bash
# Simulate a real-time listener using the sample story. Never open an audio device.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
SDKROOT=$(xcrun --show-sdk-path)
export SDKROOT LIBRARY_PATH="$SDKROOT/usr/lib${LIBRARY_PATH:+:$LIBRARY_PATH}"
export MAX_READER_SOAK_SECONDS=${MAX_READER_SOAK_SECONDS:-28800}
echo "$(date -u) Starting ${MAX_READER_SOAK_SECONDS}s of silent playback"
trap 'echo "$(date -u) Overnight job exited with status $?"' EXIT
/usr/bin/caffeinate -i cargo test --release --locked --lib speech::endurance::silent_playback -- --exact --ignored --nocapture
