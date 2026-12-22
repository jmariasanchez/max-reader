#!/bin/bash
# Limit by MAX_READER_LIBRARY_SECONDS or MAX_READER_LIBRARY_ITERATIONS (first wins).
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
SDKROOT=$(xcrun --show-sdk-path)
export SDKROOT LIBRARY_PATH="$SDKROOT/usr/lib"
if [[ -z ${MAX_READER_LIBRARY_ITERATIONS:-} ]]; then
    export MAX_READER_LIBRARY_SECONDS=${MAX_READER_LIBRARY_SECONDS:-28800}
    export MAX_READER_LIBRARY_INTERVAL_MS=${MAX_READER_LIBRARY_INTERVAL_MS:-10000}
fi
# Run the exact artifact directly after Cargo releases its build lock.
binary=$(cargo test --release --locked --bin max-reader --no-run --message-format=json-render-diagnostics |
    /usr/bin/python3 -c '
import json, sys
paths = [m["executable"] for m in map(json.loads, sys.stdin)
         if m.get("executable") and m["profile"]["test"] and m["target"]["name"] == "max-reader"]
path, = paths
print(path)')
test_name=reader::tests::soak::library_switches
[[ $("$binary" --list --ignored --exact "$test_name") == *"$test_name: test"* ]] || {
    echo "Missing test: $test_name" >&2
    exit 1
}
echo "$(date -u) Starting silent library soak"
exec /usr/bin/caffeinate -i "$binary" --exact "$test_name" --ignored --nocapture
