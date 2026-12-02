set -euo pipefail

test "${GITHUB_ACTIONS:-}" = true
test "$TEST_VERSION" != "$TEST_FROM"
case "$TEST_INSTALLER" in deb|AppImage) ;; *) exit 2 ;; esac
qa="$RUNNER_TEMP/nolora-public-upgrade"
mkdir -p "$qa/library" "$qa/config" "$qa/data/app.nolora.desktop" "$qa/cache"
export XDG_CONFIG_HOME="$qa/config" XDG_DATA_HOME="$qa/data" XDG_CACHE_HOME="$qa/cache"
export APPIMAGE_EXTRACT_AND_RUN=1 WEBKIT_DISABLE_DMABUF_RENDERER=1 TAURI_WEBVIEW_AUTOMATION=true
export TEST_NOTE="$qa/library/Upgrade.md"
printf '# Upgrade\n\nRelease verification note.\n' > "$TEST_NOTE"
note_id=$(cat /proc/sys/kernel/random/uuid)
jq -n --arg id "$note_id" --arg path "$qa/library" --arg identity "$(stat -c '%d:%i' "$qa/library")" \
  '{active:$id,locations:[{id:$id,path:$path,identity:$identity}]}' > "$XDG_DATA_HOME/app.nolora.desktop/libraries.json"
mkdir -p "$XDG_DATA_HOME/app.nolora.desktop/libraries/$note_id"
printf '{"lastPath":"Upgrade.md","recent":["Upgrade.md"],"favorites":[],"draftId":null}\n' > "$XDG_DATA_HOME/app.nolora.desktop/libraries/$note_id/preferences.json"
printf '"en"\n' > "$XDG_DATA_HOME/app.nolora.desktop/language.json"

for version in "$TEST_FROM" "$TEST_VERSION"; do
  file="Nolora_${version}_amd64.$TEST_INSTALLER"
  url="https://github.com/peng2132/Nolora/releases/download/v$version"
  curl -fsSL --retry 3 "$url/SHA256SUMS.txt" > "$qa/sums-$version"
  hash=$(awk -v key="$file" '$2 == key || $2 == "./"key {print $1}' "$qa/sums-$version")
  [[ "$hash" =~ ^[0-9a-f]{64}$ ]]
  if test "$version" = "$TEST_FROM"; then
    old="$qa/$file"
    curl -fsSL --retry 3 "$url/$file" > "$old"
    echo "$hash  $old" | sha256sum -c -
  else
    export TEST_UPDATED_SHA="$hash"
  fi
done
if test "$TEST_INSTALLER" = deb; then
  sudo dpkg -i "$old"
  export TEST_APP="$(command -v nolora)" TEST_DEB_NAME="$(dpkg-deb -f "$old" Package)"
else
  chmod u+x "$old"
  export TEST_APP="$old"
fi
WebKitWebDriver --host=127.0.0.1 --port=39148 > "$qa/driver.log" 2>&1 &
driver=$!
trap 'kill "$driver" 2>/dev/null || true' EXIT
node scripts/linux-public-update.mjs defer
node scripts/linux-public-update.mjs install
node scripts/linux-public-update.mjs reopen
