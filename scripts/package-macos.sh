#!/bin/bash
# Run after scripts/build-macos.sh. Preserve any previous bundle beside the new one.
set -euo pipefail
cd "$(dirname "$0")/.."
release=target/release
binary=${CARGO_TARGET_DIR:-target}/release/max-reader
app="$release/Max Reader.app"
if [[ ! -f "$binary" || ! -x "$binary" ]]; then
    echo "Missing executable $binary. Run scripts/build-macos.sh first." >&2
    exit 1
fi
version=$(sed -nE 's/^version *= *"([0-9.]+)"$/\1/p' Cargo.toml | head -1)
: "${version:?Expected a numeric package version in Cargo.toml}"
mkdir -p "$release"
stage=$(mktemp -d "$release/.package.XXXXXXXX")
bundle="$stage/Max Reader.app"
contents="$bundle/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
/bin/cp -X "$binary" "$contents/MacOS/max-reader"
/bin/cp -X assets/MaxReader.icns "$contents/Resources/"
python3 scripts/notices.py "$contents/Resources/ThirdPartyNotices.txt"
test -s "$contents/Resources/ThirdPartyNotices.txt"
cat > "$contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleIdentifier</key><string>dev.jmariasanchez.max-reader</string>
    <key>CFBundleName</key><string>Max Reader</string>
    <key>CFBundleExecutable</key><string>max-reader</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleIconFile</key><string>MaxReader.icns</string>
    <key>CFBundleShortVersionString</key><string>$version</string>
    <key>CFBundleVersion</key><string>$version</string>
    <key>NSHighResolutionCapable</key><true/>
    <key>CFBundleDocumentTypes</key>
    <array>
        <dict>
            <key>CFBundleTypeName</key><string>PDF Document</string>
            <key>CFBundleTypeRole</key><string>Viewer</string>
            <key>LSHandlerRank</key><string>Alternate</string>
            <key>LSItemContentTypes</key><array><string>com.adobe.pdf</string></array>
        </dict>
        <dict>
            <key>CFBundleTypeName</key><string>EPUB Book</string>
            <key>CFBundleTypeRole</key><string>Viewer</string>
            <key>LSHandlerRank</key><string>Alternate</string>
            <key>LSItemContentTypes</key><array><string>org.idpf.epub-container</string></array>
        </dict>
    </array>
</dict>
</plist>
PLIST
plutil -lint "$contents/Info.plist"
codesign --force --sign - --timestamp=none "$bundle"
codesign --verify --strict --verbose=2 "$bundle"
previous="$stage/previous.app"
if [[ -L "$app" || ( -e "$app" && ! -d "$app" ) ]]; then
    echo "Refusing to replace non-directory or symlink: $app" >&2
    exit 1
fi
if [[ -d "$app" ]]; then
    mv "$app" "$previous"
    echo "Previous bundle preserved at $previous"
fi
if ! mv "$bundle" "$app"; then
    if [[ -d "$previous" ]]; then mv "$previous" "$app"; fi
    exit 1
fi
echo "Packaged $app"
