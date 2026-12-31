#!/usr/bin/env bash
# Install the Roundtable server as a background service for this user, on Linux (systemd) or macOS (launchd). Idempotent.
#   ./install.sh            install and start (listens on your network, port 7330)
#   ./install.sh --remove   stop and remove the service (your data stays)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
node="$(command -v node || true)"
[ -n "$node" ] || { echo "Install Node.js 22.18 or newer first: https://nodejs.org"; exit 1; }
major="$("$node" -p 'process.versions.node.split(".")[0]')"; minor="$("$node" -p 'process.versions.node.split(".")[1]')"
{ [ "$major" -gt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -ge 18 ]; }; } || { echo "Node.js $major.$minor is too old: 22.18 or newer is needed"; exit 1; }
mkdir -p "$HOME/.config/roundtable" && chmod 700 "$HOME/.config/roundtable"
path_now="$(dirname "$node"):$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
if [ "$(uname)" = Darwin ]; then
  plist="$HOME/Library/LaunchAgents/app.roundtable.server.plist"
  if [ "${1:-}" = --remove ]; then launchctl unload "$plist" 2>/dev/null || true; rm -f "$plist"; echo "Removed."; exit 0; fi
  mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
  cat > "$plist" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>app.roundtable.server</string>
  <key>ProgramArguments</key><array><string>$node</string><string>$here/src/main.ts</string><string>serve</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$path_now</string></dict>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/roundtable.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/roundtable.log</string>
</dict></plist>
PL
  launchctl unload "$plist" 2>/dev/null || true; launchctl load "$plist"
else
  unit="$HOME/.config/systemd/user/roundtable.service"
  if [ "${1:-}" = --remove ]; then systemctl --user disable --now roundtable 2>/dev/null || true; rm -f "$unit"; systemctl --user daemon-reload; echo "Removed."; exit 0; fi
  mkdir -p "$(dirname "$unit")"
  cat > "$unit" <<UNIT
[Unit]
Description=Roundtable server
After=network-online.target

[Service]
ExecStart=$node $here/src/main.ts serve
Environment=PATH=$path_now
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload; systemctl --user enable --now roundtable
  loginctl enable-linger "$USER" 2>/dev/null || echo "(Run 'sudo loginctl enable-linger $USER' to keep it running after you log out.)"
fi
for i in $(seq 1 20); do "$node" -e 'fetch("http://127.0.0.1:7330/api/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' && break; sleep 0.5; done
echo "Roundtable server is running on port 7330."
echo "Pair the app: $node $here/src/main.ts pair"
