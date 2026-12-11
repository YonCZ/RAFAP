#!/usr/bin/env bash
set -euo pipefail

HOST="${BRIDGE_HOST:-127.0.0.1}"
PORT="${BRIDGE_PORT:-3002}"

osascript <<'OSA'
tell application "Figma" to activate
delay 1.5
tell application "System Events"
  tell process "Figma"
    set frontmost to true
    delay 0.4
    key code 53
    delay 0.4
    key code 53
    delay 0.4
    key code 53
    delay 0.4
    click menu item "Figma Agent" of menu "Development" of menu item "Development" of menu "Plugins" of menu bar 1
  end tell
end tell
OSA

echo "Plugin reopened. It reconnects to the bridge within a few seconds."
echo "Verify: curl -s http://${HOST}:${PORT}/api/health"
