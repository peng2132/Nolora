#!/bin/sh
set -eu

if [ "$(uname -s)" != Darwin ]; then
  echo "The native input tests require macOS."
  exit 1
fi

: "${NOLORA_TEST_RUN_DIR:?Set NOLORA_TEST_RUN_DIR to a writable test output directory}"
xcrun clang -fobjc-arc -fblocks -framework AppKit -framework Carbon -framework WebKit -framework ImageIO -framework CoreGraphics \
  tests/native/input-properties.m tests/native/icon-properties.m -o "$NOLORA_TEST_RUN_DIR/nolora-native-tests"
"$NOLORA_TEST_RUN_DIR/nolora-native-tests" src-tauri/icons/icon.icns
