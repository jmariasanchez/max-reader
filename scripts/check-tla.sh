#!/usr/bin/env bash
# TLC writes checkpoints and counterexamples. Keep them out of the source tree.
set -euo pipefail
cd "$(dirname "$0")/.."
version=1.8.0
sha=b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7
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
    curl -fsSL --proto '=https' --proto-redir '=https' --max-time 120 \
        "https://github.com/tlaplus/tlaplus/releases/download/v$version/tla2tools.jar" \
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
