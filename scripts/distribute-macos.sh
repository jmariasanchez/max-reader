#!/bin/bash
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin LC_ALL=C
unset CDPATH
cd "$(dirname "$0")/.."

fail() { echo "Distribution stopped: $*" >&2; exit 1; }
usage() {
    cat <<'HELP'
Usage: scripts/distribute-macos.sh --preflight
       scripts/distribute-macos.sh --submit --identity SHA1 --profile NAME
--preflight checks the local ad hoc bundle only (also the default).
--submit signs a private copy and sends it to Apple for notarization.
Use a valid Developer ID Application identity fingerprint and a stored
notarytool profile. Defaults: MAX_READER_SIGN_IDENTITY, MAX_READER_NOTARY_PROFILE.
HELP
}
mode=preflight
identity=${MAX_READER_SIGN_IDENTITY:-}
profile=${MAX_READER_NOTARY_PROFILE:-}
case ${1:-} in
    --help|-h) usage; exit 0 ;;
    --submit) mode=submit; shift ;;
    --preflight) shift ;;
esac
while (($#)); do
    [[ $mode == submit && $# -ge 2 && -n $2 && $2 != -* ]] || fail 'Invalid arguments. See --help.'
    case $1 in
        --identity) identity=$2 ;;
        --profile) profile=$2 ;;
        *) fail "Unknown argument: $1" ;;
    esac
    shift 2
done
if [[ $mode == submit ]]; then
    [[ $identity =~ ^[A-Fa-f0-9]{40}$ ]] || fail 'Expected a signing identity SHA-1 fingerprint.'
    [[ $profile =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$ ]] || fail 'Expected a notary keychain profile name.'
fi

source_app='target/release/Max Reader.app'
[[ ! -L target && ! -L target/release ]] || fail 'Symlinked target or release directory.'
check_bundle() {
    local app=$1 contents=$1/Contents info=$1/Contents/Info.plist signature unexpected
    [[ -d $app && ! -L $app ]] || fail "Missing or linked bundle: $app"
    unexpected=$(find "$app" ! -type d ! -type f -print)
    [[ -z $unexpected ]] || fail 'Unexpected links or special files in bundle.'
    [[ -s $contents/Resources/ThirdPartyNotices.txt ]] || fail 'Missing ThirdPartyNotices.txt.'
    [[ -x $contents/MacOS/max-reader && -f $contents/MacOS/max-reader ]] || fail 'Missing executable.'
    python3 - "$contents/MacOS/max-reader" "$contents/Resources/ThirdPartyNotices.txt" <<'PY'
import os, pathlib, sys
for name in sys.argv[1:]:
    data = pathlib.Path(name).read_bytes()
    if any(path in data for path in (b'/Users/', os.getcwdb(), os.fsencode(os.path.expanduser('~')))):
        sys.exit('Private build paths detected. Rebuild with scripts/build-macos.sh and repackage.')
PY
    [[ $(plutil -extract CFBundleIdentifier raw "$info") == dev.jmariasanchez.max-reader &&
       $(plutil -extract CFBundleExecutable raw "$info") == max-reader ]] || fail 'Unexpected app metadata.'
    codesign --verify --strict --deep "$app"
    signature=$(codesign -dv "$app" 2>&1)
    grep -qx 'Signature=adhoc' <<< "$signature" || fail 'Expected an ad hoc signature.'
    version=$(plutil -extract CFBundleShortVersionString raw "$info")
    [[ $version =~ ^[0-9]+(\.[0-9]+)*$ ]] || fail 'Invalid version.'
    arch=$(lipo -archs "$contents/MacOS/max-reader")
    case $arch in
        arm64) ;;
        *) fail "Unsupported architectures: $arch" ;;
    esac
}
check_bundle "$source_app"
if [[ $mode == preflight ]]; then
    echo "Local bundle OK: Max Reader $version ($arch). No credentials checked."
    exit 0
fi

identity=$(tr '[:lower:]' '[:upper:]' <<< "$identity")
identities=$(security find-identity -v -p codesigning)
grep -Eq "^[[:space:]]*[0-9]+\\) $identity \"Developer ID Application: " <<< "$identities" || fail 'No matching valid Developer ID Application identity.'
xcrun --find notarytool >/dev/null
xcrun --find stapler >/dev/null
stage=$(mktemp -d target/.distribution.XXXXXXXX)
echo "Private work directory retained: $stage"
app="$stage/Max Reader.app"
ditto "$source_app" "$app"
check_bundle "$app"
zip="Max-Reader-$version-$arch.zip"
dist=target/dist
[[ ! -L $dist ]] || fail 'Linked output directory.'
mkdir -p "$dist"
for file in "$zip" "$zip.sha256"; do
    [[ ! -e $dist/$file && ! -L $dist/$file ]] || fail "Output exists: $file"
done

verify_signed() {
    local details
    codesign --verify --strict --deep -R='anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$1"
    details=$(codesign -dvvv "$1" 2>&1)
    grep -q '^Timestamp=.' <<< "$details" || fail 'Missing secure timestamp.'
    grep -q 'flags=.*runtime' <<< "$details" || fail 'Missing hardened runtime.'
}
codesign --force --options runtime --timestamp --sign "$identity" "$app"
verify_signed "$app"
ditto -c -k --keepParent "$app" "$stage/submission.zip"
xcrun notarytool submit "$stage/submission.zip" --keychain-profile "$profile" --wait --output-format json > "$stage/result.json"
[[ $(plutil -extract status raw "$stage/result.json") == Accepted ]] || fail "Not accepted. See $stage/result.json"
xcrun stapler staple "$app"
ditto -c -k --keepParent "$app" "$stage/$zip"
ditto -x -k "$stage/$zip" "$stage/check"
restored="$stage/check/Max Reader.app"
verify_signed "$restored"
xcrun stapler validate "$restored"
spctl --assess --type execute --verbose "$restored"
(
    cd "$stage"
    shasum -a 256 "$zip" > "$zip.sha256"
    shasum -a 256 -c "$zip.sha256"
)
# Hard links fail on existing files, even if another run won the race.
ln -h "$stage/$zip" "$dist/$zip"
ln -h "$stage/$zip.sha256" "$dist/$zip.sha256"
(cd "$dist" && shasum -a 256 -c "$zip.sha256")
echo "Verified $dist/$zip and $dist/$zip.sha256"
