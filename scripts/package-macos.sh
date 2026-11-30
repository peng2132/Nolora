#!/usr/bin/env bash
set -euo pipefail

for setting in APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID; do
  if [[ -z "${!setting:-}" ]]; then
    echo "::error::Missing $setting in the release environment."
    exit 1
  fi
done

bundle="${CARGO_TARGET_DIR:?Set the Cargo target directory}/aarch64-apple-darwin/release/bundle"
TAURI_BUNDLER_DMG_IGNORE_CI=true npm run desktop -- build --ci --target aarch64-apple-darwin --bundles app,dmg "$@" -- --locked

shopt -s nullglob
app="$bundle/macos/Nolora.app"
installers=("$bundle"/dmg/Nolora_*_aarch64.dmg)
if [[ ! -d "$app" || ${#installers[@]} -ne 1 ]]; then
  echo "::error::Expected Nolora.app and one Apple Silicon DMG."
  exit 1
fi

dmg="${installers[0]}"
codesign --verify --deep --strict "$app"
codesign --display --verbose=2 "$app" 2>&1 | grep -F 'Authority=Developer ID Application:' >/dev/null
xcrun stapler validate "$app"
codesign --verify --strict "$dmg"
hdiutil verify "$dmg"
mount_info=$(hdiutil attach -readonly -nobrowse -plist "$dmg")
mount_point=$(xmllint --nonet --xpath 'string((//key[.="mount-point"]/following-sibling::string)[1])' - <<< "$mount_info")
trap 'hdiutil detach "$mount_point" >/dev/null' EXIT
test -s "$mount_point/.DS_Store"
cmp src-tauri/installer/macos-background.png "$mount_point/.background/macos-background.png"
(cd "$bundle/dmg" && shasum -a 256 "$(basename "$dmg")") > "$bundle/dmg/SHA256SUMS.txt"
