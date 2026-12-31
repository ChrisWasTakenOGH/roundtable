#!/usr/bin/env bash
# Install the Roundtable desktop app for this user: Electron, a launcher, the menu entry and the icon. Idempotent.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here"
command -v node >/dev/null || { echo "Node.js 22 or newer is needed (https://nodejs.org)"; exit 1; }
npm install --no-audit --no-fund
[ -x node_modules/electron/dist/electron ] || node node_modules/electron/install.js
mkdir -p ~/.local/bin ~/.local/share/applications ~/.local/share/icons/hicolor/512x512/apps
cat > ~/.local/bin/roundtable <<LAUNCH
#!/usr/bin/env bash
flags=()
[ -n "\${WAYLAND_DISPLAY:-}" ] && flags=(--ozone-platform=wayland --enable-features=WaylandWindowDecorations)
exec "$here/node_modules/electron/dist/electron" "$here" "\${flags[@]}" "\$@"
LAUNCH
chmod +x ~/.local/bin/roundtable
cp ui/icon.png ~/.local/share/icons/hicolor/512x512/apps/roundtable.png
cp roundtable.desktop ~/.local/share/applications/roundtable.desktop
command -v update-desktop-database >/dev/null && update-desktop-database ~/.local/share/applications || true
echo "Installed. Open Roundtable from your app menu, or run: roundtable"
