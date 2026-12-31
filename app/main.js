// Roundtable desktop app: a window onto your Roundtable server. The device token is kept encrypted by the OS keyring.
const { app, BrowserWindow, ipcMain, safeStorage, shell, nativeTheme } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const https = require("node:https");
const { spawn, execFile } = require("node:child_process");

const settingsFile = () => path.join(app.getPath("userData"), "settings.json");
function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), "utf8")); } catch { return {}; }
}
function writeSettings(s) {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true, mode: 0o700 });
  fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2), { mode: 0o600 });
}
function token() {
  const s = readSettings();
  if (!s.token) return null;
  try { return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(s.token, "base64")) : s.token; }
  catch { return null; }
}
function saveToken(t) {
  const s = readSettings();
  s.token = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(t).toString("base64") : t;
  s.tokenEncrypted = safeStorage.isEncryptionAvailable();
  writeSettings(s);
}

function request(method, p, body, onData) {
  const s = readSettings();
  if (!s.server) return Promise.reject(new Error("no server set"));
  const u = new URL(p, s.server);
  const lib = u.protocol === "https:" ? https : http;
  const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  const headers = { "content-type": "application/json" };
  const t = token(); if (t) headers.authorization = `Bearer ${t}`;
  if (data) headers["content-length"] = String(data.length);
  return new Promise((resolve, reject) => {
    const req = lib.request(u, { method, headers, ca: s.caFile ? fs.readFileSync(s.caFile) : undefined }, (res) => {
      let all = "", buf = "";
      res.on("data", (c) => {
        const t = c.toString("utf8");
        if (!onData) { all += t; return; }
        buf += t;
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const d = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
          if (d) { try { onData(JSON.parse(d)); } catch { /* ignore */ } }
        }
      });
      res.on("end", () => {
        if (onData) {
          const d = buf.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
          if (d) { try { onData(JSON.parse(d)); } catch { /* ignore */ } }
          return resolve({ status: res.statusCode });
        }
        let j = {}; try { j = all ? JSON.parse(all) : {}; } catch { j = { error: all.slice(0, 200) }; }
        resolve({ status: res.statusCode, body: j });
      });
    });
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

// The look follows your desktop: a rice theme file if there is one, else a bundled theme.
function theme() {
  const s = readSettings();
  const name = s.theme || "desktop";
  const bundled = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, "themes", `${n}.json`), "utf8"));
  if (name === "desktop") {
    const file = s.desktopThemeFile || path.join(os.homedir(), ".cache", "rice", "theme.json");
    try {
      const t = JSON.parse(fs.readFileSync(file, "utf8"));
      const o = t.palette?.overrides ?? t.colors ?? t;
      let base; try { base = bundled(String(t.id ?? "").replace(/[^a-z0-9-]/g, "")); } catch { base = bundled(t.mode === "light" ? "paper" : "night"); }
      return { ...base, name: `Desktop (${t.name ?? "theme file"})`, colors: { ...base.colors,
        bg: o.surface ?? base.colors.bg, panel: o.surface_container ?? base.colors.panel, raised: o.surface_container_high ?? base.colors.raised,
        ink: o.on_surface ?? base.colors.ink, dim: o.on_surface_variant ?? base.colors.dim, line: o.outline_variant ?? base.colors.line,
        accent: o.ansi_red ?? o.primary ?? base.colors.accent, good: o.ansi_green ?? base.colors.good } };
    } catch { return bundled(nativeTheme.shouldUseDarkColors ? "night" : "paper"); }
  }
  try { return bundled(name); } catch { return bundled("night"); }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1240, height: 820, minWidth: 760, minHeight: 520, title: "Roundtable", backgroundColor: theme().colors.bg,
    autoHideMenuBar: true, icon: path.join(__dirname, "ui", "icon.png"),
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, "ui", "index.html"));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { e.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); });
}

ipcMain.handle("settings:get", () => { const s = readSettings(); return { server: s.server ?? "", theme: s.theme ?? "desktop", paired: !!token() }; });
ipcMain.handle("settings:set", (_e, patch) => {
  const s = readSettings();
  for (const k of ["server", "theme", "desktopThemeFile", "caFile"]) if (k in patch) s[k] = patch[k];
  if (s.server) s.server = s.server.replace(/\/+$/, "");
  writeSettings(s); return true;
});
ipcMain.handle("theme:get", () => theme());
ipcMain.handle("themes:list", () => ["desktop", ...fs.readdirSync(path.join(__dirname, "themes")).map((f) => f.replace(/\.json$/, ""))]);
ipcMain.handle("pair", async (_e, { server, code }) => {
  const s = readSettings(); s.server = server.replace(/\/+$/, ""); delete s.token; writeSettings(s);
  const r = await request("POST", "/api/pair", { code, name: `${os.hostname()} (desktop)` });
  if (r.status !== 200) throw new Error(r.body?.error || `pairing failed (${r.status})`);
  saveToken(r.body.token);
  return true;
});
ipcMain.handle("unpair", () => { const s = readSettings(); delete s.token; delete s.localServer; writeSettings(s); if (serverChild) serverChild.kill(); return true; });
ipcMain.handle("api", async (_e, { method, path: p, body }) => request(method, p, body));
const running = new Map();
ipcMain.handle("ask", async (e, { id, body }) => {
  running.set(id, true);
  try {
    await request("POST", "/api/ask", body, (ev) => { if (!e.sender.isDestroyed()) e.sender.send("ask:event", { id, ev }); });
  } finally { running.delete(id); }
  return true;
});
ipcMain.handle("open", (_e, url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); });

// ---------- "Use this computer": run the Roundtable server inside the app, with Electron's own Node.
let serverChild = null;
const serverMain = () => app.isPackaged ? path.join(process.resourcesPath, "server", "src", "main.ts") : path.join(__dirname, "..", "server", "src", "main.ts");
function serverEnv() {
  const home = os.homedir(), sep = process.platform === "win32" ? ";" : ":";
  const extra = process.platform === "win32"
    ? [path.join(process.env.APPDATA || "", "npm"), path.join(home, ".local", "bin")]
    : ["/opt/homebrew/bin", "/usr/local/bin", path.join(home, ".local", "bin"), path.join(home, ".npm-global", "bin"), path.join(home, ".bun", "bin")];
  return { ...process.env, ELECTRON_RUN_AS_NODE: "1", ROUNDTABLE_CONFIG: path.join(app.getPath("userData"), "server.json"),
           PATH: [process.env.PATH || "", ...extra].join(sep) };
}
function ensureServerConfig(share) {
  const file = path.join(app.getPath("userData"), "server.json");
  let c = {}; try { c = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* first run */ }
  c.name ??= `Roundtable (${os.hostname()})`;
  c.listen = { host: share ? "0.0.0.0" : "127.0.0.1", port: c.listen?.port ?? 7330 };
  c.dataDir ??= path.join(app.getPath("userData"), "server-data");
  c.providers ??= []; c.roles ??= {};
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(c, null, 2), { mode: 0o600 });
  return c;
}
function startServer() {
  if (serverChild) return;
  serverChild = spawn(process.execPath, [serverMain(), "serve"], { env: serverEnv(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const log = fs.createWriteStream(path.join(app.getPath("userData"), "server.log"), { flags: "a" });
  serverChild.stdout.pipe(log); serverChild.stderr.pipe(log);
  serverChild.on("exit", () => { serverChild = null; });
}
const health = (port) => new Promise((resolve) => {
  http.get({ host: "127.0.0.1", port, path: "/api/health", timeout: 1500 }, (r) => { r.resume(); resolve(r.statusCode === 200); })
    .on("error", () => resolve(false)).on("timeout", function () { this.destroy(); resolve(false); });
});
ipcMain.handle("local:use", async (_e, { share }) => {
  const c = ensureServerConfig(!!share);
  if (serverChild) { serverChild.kill(); await new Promise((r) => setTimeout(r, 600)); }
  startServer();
  for (let i = 0; i < 40 && !(await health(c.listen.port)); i++) await new Promise((r) => setTimeout(r, 250));
  if (!(await health(c.listen.port))) throw new Error(`the built-in server did not start (is port ${c.listen.port} in use?)`);
  const code = await new Promise((resolve, reject) => execFile(process.execPath, [serverMain(), "pair"], { env: serverEnv() },
    (err, out) => err ? reject(err) : resolve(String(out).split(": ").pop().trim())));
  const s = readSettings(); s.server = `http://127.0.0.1:${c.listen.port}`; s.localServer = true; s.shareServer = !!share; delete s.token; writeSettings(s);
  const r = await request("POST", "/api/pair", { code, name: `${os.hostname()} (this computer)` });
  if (r.status !== 200) throw new Error(r.body?.error || "pairing with the built-in server failed");
  saveToken(r.body.token);
  return true;
});
ipcMain.handle("local:state", () => ({ local: !!readSettings().localServer, share: !!readSettings().shareServer, running: !!serverChild }));
app.on("will-quit", () => { if (serverChild) serverChild.kill(); });

app.setName("Roundtable");
if (process.env.ROUNDTABLE_PROFILE) app.setPath("userData", path.resolve(process.env.ROUNDTABLE_PROFILE));   // a separate profile (testing, or two setups)
app.whenReady().then(() => { if (readSettings().localServer) startServer(); createWindow(); });
app.on("window-all-closed", () => app.quit());
