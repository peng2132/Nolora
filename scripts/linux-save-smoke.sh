set -euo pipefail

qa="$RUNNER_TEMP/nolora-linux"
mkdir -p "$qa"
export XDG_DATA_HOME="$qa/data"
export XDG_CACHE_HOME="$qa/cache"
export XDG_CONFIG_HOME="$qa/config"
export WEBKIT_DISABLE_DMABUF_RENDERER=1
export APPIMAGE_EXTRACT_AND_RUN=1
export TAURI_WEBVIEW_AUTOMATION=true

download_package() {
    local version="$1" name="Nolora_$1_amd64.$TEST_INSTALLER"
    local from="https://github.com/peng2132/Nolora/releases/download/v$version"
    curl --fail --silent --show-error --location "$from/$name" -o "$qa/$name"
    curl --fail --silent --show-error --location "$from/SHA256SUMS.txt" -o "$qa/sums-$version.txt"
    (cd "$qa" && awk -v name="$name" '$2 == "./" name || $2 == name { print }' "sums-$version.txt" | sha256sum -c - >&2)
    printf '%s\n' "$qa/$name"
}

install_package() {
    local package="$1"
    if [ "$TEST_INSTALLER" = deb ]; then
        sudo dpkg -i "$package" >&2
        command -v nolora
    else
        chmod u+x "$package"
        printf '%s\n' "$package"
    fi
}

seed_library() {
    library="$1"
    mkdir -p "$library" "$XDG_DATA_HOME/app.nolora.desktop"
    local id identity
    id=$(cat /proc/sys/kernel/random/uuid)
    identity=$(stat -c '%d:%i' "$library")
    jq -n --arg id "$id" --arg identity "$identity" --arg path "$library" \
        '{active: $id, locations: [{id: $id, identity: $identity, path: $path}]}' > "$XDG_DATA_HOME/app.nolora.desktop/libraries.json"
}

exercise_note() {
    local driver_pid result=0
    WebKitWebDriver --host=127.0.0.1 --port=39148 > "$qa/webdriver.log" 2>&1 &
    driver_pid=$!
    node scripts/linux-desktop-smoke.mjs "$1" "$library" "$2" "$3" || result=$?
    kill "$driver_pid" 2>/dev/null || true
    wait "$driver_pid" 2>/dev/null || true
    if [ "$result" -ne 0 ]; then
        cat "$qa/webdriver.log" >&2
        return "$result"
    fi
    # An extracted AppImage runs the app in a child of the launcher. Let the
    # app release the single-instance lock before starting the next package.
    for attempt in $(seq 1 50); do
        if ! pgrep -u "$(id -u)" -x nolora >/dev/null; then return; fi
        sleep 0.2
    done
    echo "Nolora remained running after the test session closed." >&2
    return 1
}

old=$(install_package "$(download_package 0.1.2)")
seed_library "$qa/upgrade-library"
exercise_note "$old" '' 'Synthetic Linux upgrade note'
printf 'Installed and exercised v0.1.2 %s.\n' "$TEST_INSTALLER"

if [ "$TEST_SOURCE" = published ] || [ "$TEST_SOURCE" = linux-fixture ]; then
    candidate=$(download_package "$TEST_VERSION")
else
    candidate=$(find "$RUNNER_TEMP/candidate" -name "Nolora_${TEST_VERSION}_amd64.$TEST_INSTALLER" -type f -print -quit)
    test -n "$candidate"
fi
app=$(install_package "$candidate")
exercise_note "$app" 'Synthetic Linux upgrade note' 'Preserved and edited after upgrade'
exercise_note "$app" 'Preserved and edited after upgrade' 'Reopened after restart'
printf 'Upgraded %s, reopened the original library, and autosaved edits after restart.\n' "$TEST_INSTALLER"

seed_library "$qa/fresh-library"
exercise_note "$app" '' 'Synthetic Linux fresh installation'
printf 'Created and saved from an empty library using %s.\n' "$TEST_INSTALLER"
