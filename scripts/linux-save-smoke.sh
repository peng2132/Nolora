set -euo pipefail

qa="$RUNNER_TEMP/nolora-linux"
mkdir -p "$qa"
export XDG_DATA_HOME="$qa/data"
export XDG_CACHE_HOME="$qa/cache"
export XDG_CONFIG_HOME="$qa/config"
export WEBKIT_DISABLE_DMABUF_RENDERER=1
export APPIMAGE_EXTRACT_AND_RUN=1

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

wait_for() {
    local description="$1"
    shift
    for attempt in $(seq 1 100); do
        if "$@"; then return; fi
        sleep 0.2
    done
    printf 'Timed out waiting for %s\n' "$description" >&2
    cat "$qa/application.log" >&2
    exit 1
}

app_pid=
window=
cleanup() {
    if [ -n "$app_pid" ] && kill -0 "$app_pid" 2>/dev/null; then kill "$app_pid"; fi
}
trap cleanup EXIT

launch_app() {
    local app="$1"
    "$app" > "$qa/application.log" 2>&1 &
    app_pid=$!
    window=$(wait_for 'Nolora window' xdotool search --onlyvisible --name '^Nolora$' | head -n 1)
    xdotool windowactivate --sync "$window"
    # Let the WebView restore the library and finish its initial render.
    sleep 2
}

app_exited() {
    ! kill -0 "$app_pid" 2>/dev/null
}

close_app() {
    xdotool key alt+F4
    wait_for 'normal app exit' app_exited
    wait "$app_pid"
    app_pid=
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

create_note() {
    xdotool key ctrl+n
    wait_for 'Markdown file creation' test -f "$library/未命名.md"
    sleep 0.8
}

edit_note() {
    local marker="$1"
    xdotool key ctrl+End
    xdotool type --clearmodifiers --delay 35 "$marker"
    wait_for 'an autosaved edit' grep -Fq "$marker" "$library/未命名.md"
}

openbox > "$qa/desktop.log" 2>&1 &
old=$(install_package "$(download_package 0.1.2)")
seed_library "$qa/upgrade-library"
launch_app "$old"
create_note
edit_note 'Synthetic Linux upgrade note'
close_app
printf 'Installed and exercised v0.1.2 %s.\n' "$TEST_INSTALLER"

if [ "$TEST_SOURCE" = published ] || [ "$TEST_SOURCE" = linux-fixture ]; then
    candidate=$(download_package "$TEST_VERSION")
else
    candidate=$(find "$RUNNER_TEMP/candidate" -name "Nolora_${TEST_VERSION}_amd64.$TEST_INSTALLER" -type f -print -quit)
    test -n "$candidate"
fi
app=$(install_package "$candidate")
launch_app "$app"
grep -Fq 'Synthetic Linux upgrade note' "$library/未命名.md"
edit_note 'Preserved and edited after upgrade'
close_app
launch_app "$app"
edit_note 'Reopened after restart'
close_app
printf 'Upgraded %s, reopened the original library, and autosaved edits after restart.\n' "$TEST_INSTALLER"

seed_library "$qa/fresh-library"
launch_app "$app"
create_note
edit_note 'Synthetic Linux fresh installation'
close_app
printf 'Created and saved from an empty library using %s.\n' "$TEST_INSTALLER"
