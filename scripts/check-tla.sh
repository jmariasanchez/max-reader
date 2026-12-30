#!/usr/bin/env bash
# TLC writes checkpoints and counterexamples. Keep them out of the source tree.
set -euo pipefail
cd "$(dirname "$0")/.."
# Upstream replaces the v1.8.0 assets and removes their IDs. Use the TLC
# build tracked in the official TLA+ extension at an immutable commit.
version=30a4862
extension=96ad1f0b73619c56909928f4e1c2d7437060b8b3
sha=c953c663948041f6b198935952233aacc09bef81784c929acb26eae07bedc72c
mkdir -p target/formal
jar=${TLA2TOOLS_JAR:-"$PWD/target/formal/tla2tools-$version.jar"}
work=$(mktemp -d "$PWD/target/formal/run.XXXXXXXX")
echo "TLC artifacts: $work"
verify() {
    local digest
    if command -v sha256sum >/dev/null; then
        digest=$(sha256sum < "$1")
    else
        digest=$(shasum -a 256 < "$1")
    fi
    [[ ${digest%% *} == "$sha" ]] || { echo "Unexpected TLC $version checksum" >&2; exit 1; }
}
if [[ ! -f $jar && -z ${TLA2TOOLS_JAR:-} ]]; then
    curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 --max-time 120 \
        "https://raw.githubusercontent.com/tlaplus/vscode-tlaplus/$extension/tools/tla2tools.jar" \
        -o "$work/download.jar"
    verify "$work/download.jar"
    mv -n "$work/download.jar" "$jar"
fi
[[ $jar = /* ]] || jar="$PWD/$jar"
verify "$jar"
cp spec/{Transport,Publish}.{tla,cfg} "$work/"
cd "$work"
for model in Transport Publish; do
    java -Xmx512m -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers 1 -seed 20261221 -config "$model.cfg" "$model"
done
