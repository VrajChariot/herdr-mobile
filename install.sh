#!/bin/sh
# Installs the herdr -> Bark notification bridge as a launchd agent (macOS).
# Usage: cp bark.json.example bark.json  # put your Bark device key in it
#        ./install.sh
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
DEST="$HOME/.config/herdr"
LABEL="dev.herdr.bark-bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
NODE=$(command -v node) || { echo "node not found in PATH"; exit 1; }
HERDR=$(command -v herdr) || { echo "herdr not found in PATH"; exit 1; }
[ -f "$HERE/bark.json" ] || { echo "Create bark.json first (see bark.json.example)"; exit 1; }

mkdir -p "$DEST" "$HOME/Library/LaunchAgents"
install -m 755 "$HERE/bark-bridge.mjs" "$DEST/bark-bridge.mjs"
install -m 600 "$HERE/bark.json" "$DEST/bark.json"

# Remove the earlier ntfy-based job if present.
launchctl bootout "gui/$(id -u)/dev.herdr.ntfy-bridge" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/dev.herdr.ntfy-bridge.plist" "$DEST/ntfy-bridge.mjs" "$DEST/ntfy-bridge.log"

cat > "$PLIST" <<PLISTEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>$NODE</string>
    <string>$DEST/bark-bridge.mjs</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>$(dirname "$HERDR"):/opt/homebrew/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$DEST/bark-bridge.log</string>
  <key>StandardErrorPath</key><string>$DEST/bark-bridge.log</string>
</dict></plist>
PLISTEOF

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"

echo "Installed. Sending a test push..."
"$NODE" "$DEST/bark-bridge.mjs" --test
echo "Log: $DEST/bark-bridge.log"
