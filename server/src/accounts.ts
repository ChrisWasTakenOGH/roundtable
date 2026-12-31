// Connected accounts: sign in to a subscription with the company's own CLI, from the app. No API keys, no extra billing.
// Each account keeps its login in its own folder (CLAUDE_CONFIG_DIR / CODEX_HOME), so you can connect more than one.
import type { ChildProcess } from "node:child_process";
import { run as spawn } from "./spawn.ts";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ProviderConf, Role } from "./config.ts";

export type Kind = "claude" | "chatgpt";
export interface Account { id: string; kind: Kind; label: string; dir: string; created: string; }

export const KINDS: Record<Kind, { name: string; command: string; how: string }> = {
  claude: { name: "Claude (Pro or Max plan)", command: "claude", how: "Sign in on claude.ai, then paste the code it shows you." },
  chatgpt: { name: "ChatGPT (Plus or Pro plan, through Codex)", command: "codex", how: "Open the link, sign in, and enter the one-time code." },
};

interface Login { child: ChildProcess; url?: string; code?: string; paste: boolean; state: "starting" | "waiting" | "done" | "failed"; error?: string; out: string; }

const strip = (s: string) => s.replace(/\x1b\]8;;[^\x07\x1b]*(\x07|\x1b\\)/g, "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

export class Accounts {
  file: string;
  root: string;
  logins = new Map<string, Login>();
  constructor(dataDir: string) {
    this.root = path.join(dataDir, "accounts");
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    this.file = path.join(dataDir, "accounts.json");
  }

  list(): Account[] {
    try { return JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { return []; }
  }
  private save(a: Account[]) { fs.writeFileSync(this.file, JSON.stringify(a, null, 2), { mode: 0o600 }); }

  env(a: Pick<Account, "kind" | "dir">): Record<string, string> {
    return a.kind === "claude" ? { CLAUDE_CONFIG_DIR: a.dir } : { CODEX_HOME: a.dir };
  }

  /** Is this account logged in? Asks the CLI itself. */
  status(a: Account): Promise<boolean> {
    const [cmd, args] = a.kind === "claude" ? ["claude", ["auth", "status", "--json"]] : ["codex", ["login", "status"]];
    return new Promise((resolve) => {
      const c = spawn(cmd, args, { env: { ...process.env, ...this.env(a) }, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      c.stdout!.on("data", (d) => (out += d));
      c.on("error", () => resolve(false));
      c.on("close", (code) => {
        if (a.kind === "claude") { try { resolve(JSON.parse(out).loggedIn === true); } catch { resolve(false); } }
        else resolve(code === 0);
      });
    });
  }

  /** Start a sign-in. Resolves once the CLI shows its link (and code), or fails. */
  start(kind: Kind, label: string): Promise<{ id: string; url?: string; code?: string; paste: boolean; how: string }> {
    if (!KINDS[kind]) return Promise.reject(new Error("unknown account kind"));
    const id = `${kind}-${crypto.randomBytes(3).toString("hex")}`;
    const dir = path.join(this.root, id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const args = kind === "claude" ? ["auth", "login", "--claudeai"] : ["login", "--device-auth"];
    const child = spawn(KINDS[kind].command, args, { cwd: dir, env: { ...process.env, ...this.env({ kind, dir }), BROWSER: "/bin/false", NO_COLOR: "1" },
                                                     stdio: ["pipe", "pipe", "pipe"] });
    const login: Login = { child, paste: kind === "claude", state: "starting", out: "" };
    this.logins.set(id, login);
    const timer = setTimeout(() => child.kill("SIGTERM"), 15 * 60_000);   // codes expire in 15 minutes
    return new Promise((resolve, reject) => {
      const look = (d: Buffer) => {
        login.out = (login.out + strip(d.toString("utf8"))).slice(-8000);
        const url = login.out.match(/https:\/\/(?:claude\.ai|auth\.openai\.com|console\.anthropic\.com)\/[^\s\]\x07]+/);
        const code = login.out.match(/one-time code[^\n]*\n\s*([A-Z0-9]{4}-[A-Z0-9]{4,6})/);
        if (url && !login.url) login.url = url[0];
        if (code && !login.code) login.code = code[1];
        if (login.state === "starting" && login.url && (kind === "claude" || login.code)) {
          login.state = "waiting";
          resolve({ id, url: login.url, code: login.code, paste: login.paste, how: KINDS[kind].how });
        }
      };
      child.stdout!.on("data", look);
      child.stderr!.on("data", look);
      child.on("error", (e) => { login.state = "failed"; login.error = e.message; clearTimeout(timer); reject(new Error(`${KINDS[kind].command} is not installed on the server`)); });
      child.on("close", async (code) => {
        clearTimeout(timer);
        const ok = code === 0 && await this.status({ id, kind, label, dir, created: "" });
        login.state = ok ? "done" : "failed";
        if (ok) this.save([...this.list().filter((a) => a.id !== id), { id, kind, label: label || KINDS[kind].name, dir, created: new Date().toISOString() }]);
        else { login.error = login.out.trim().split("\n").slice(-2).join(" ").slice(0, 300) || `exited ${code}`; fs.rmSync(dir, { recursive: true, force: true }); }
        if (login.state !== "done" && !login.url) reject(new Error(login.error));
      });
    });
  }

  /** Claude's flow: the code the person copied from the sign-in page. */
  paste(id: string, code: string): boolean {
    const l = this.logins.get(id);
    if (!l || l.state !== "waiting" || !l.paste) return false;
    l.child.stdin!.write(code.trim() + "\n");
    return true;
  }

  login(id: string) {
    const l = this.logins.get(id);
    return l ? { state: l.state, error: l.error } : null;
  }

  cancel(id: string) {
    const l = this.logins.get(id);
    if (l && l.state === "waiting") l.child.kill("SIGTERM");
  }

  remove(id: string): boolean {
    const all = this.list(), a = all.find((x) => x.id === id);
    if (!a) return false;
    this.save(all.filter((x) => x.id !== id));
    fs.rmSync(a.dir, { recursive: true, force: true });
    return true;
  }

  /** Providers and role seats for every connected account. They join after the configured ones, so your order still wins. */
  providers(): { providers: ProviderConf[]; roles: Partial<Record<Role, string[]>> } {
    const providers: ProviderConf[] = [], roles: Partial<Record<Role, string[]>> = {};
    const seat = (r: Role, id: string) => (roles[r] ??= []).push(id);
    for (const a of this.list()) {
      if (a.kind === "claude") {
        for (const [m, lim] of [["haiku", 300], ["sonnet", 120], ["opus", 25]] as const) {
          const id = `${a.id}-${m}`;
          providers.push({ id, label: `${a.label} · ${m[0].toUpperCase() + m.slice(1)}`, type: "claude-code", model: m, configDir: a.dir,
                           cost: "subscription", web: true, limits: { callsPerDay: lim }, enabled: true, account: a.id });
        }
        seat("router", `${a.id}-haiku`); seat("quick", `${a.id}-haiku`); seat("write", `${a.id}-haiku`);
        for (const r of ["reason", "code", "research"] as Role[]) seat(r, `${a.id}-sonnet`);
        seat("reason", `${a.id}-opus`);
      } else {
        const id = `${a.id}-codex`;
        providers.push({ id, label: `${a.label} · Codex`, type: "codex", configDir: a.dir, cost: "subscription",
                         limits: { callsPerDay: 80 }, enabled: true, account: a.id, timeoutSec: 600 });
        seat("code", id); seat("reason", id);
      }
    }
    return { providers, roles };
  }
}
