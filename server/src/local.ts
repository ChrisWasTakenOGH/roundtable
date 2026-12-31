// Local models: find model servers people already run (Ollama, LM Studio, llama.cpp, vLLM, Jan, ...), list their models and
// add them to the table in one click. Saved in the data folder, so nobody has to edit server.json.
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { ProviderConf, Role } from "./config.ts";
import { json } from "./net.ts";

export const PRESETS = [
  { name: "Ollama", port: 11434 },
  { name: "LM Studio", port: 1234 },
  { name: "llama.cpp server", port: 8080 },
  { name: "vLLM", port: 8000 },
  { name: "Jan", port: 1337 },
  { name: "text-generation-webui", port: 5000 },
  { name: "KoboldCpp", port: 5001 },
  { name: "LocalAI", port: 8081 },
];

export interface Found { baseUrl: string; server: string; models: { model: string; roles: Role[]; size: string }[]; }
export interface Saved { id: string; label: string; baseUrl: string; keyFile?: string; models: { model: string; roles: Role[] }[]; created: string; }

/** A sensible first job for a model, from its name. People can change it. */
export function suggest(model: string): { roles: Role[]; size: string } {
  const m = model.toLowerCase();
  const b = Number((m.match(/(\d+(?:\.\d+)?)\s*b\b/) ?? m.match(/[:-](\d+(?:\.\d+)?)b/))?.[1] ?? NaN);
  if (/embed|rerank|whisper|tts|clip|vision-only/.test(m)) return { roles: [], size: "not for chat" };
  if (/cod(e|er)|starcoder|devstral|codestral/.test(m)) return { roles: ["code"], size: isNaN(b) ? "coder" : `${b}B coder` };
  if (!isNaN(b) && b <= 4) return { roles: ["router", "quick"], size: `${b}B, small and fast` };
  if (!isNaN(b) && b < 20) return { roles: ["quick", "write"], size: `${b}B, everyday work` };
  if (!isNaN(b)) return { roles: ["reason", "write"], size: `${b}B, strong` };
  return { roles: ["quick"], size: "size unknown" };
}

const portOpen = (host: string, port: number, ms = 600) => new Promise<boolean>((resolve) => {
  const s = net.connect({ host, port });
  const done = (ok: boolean) => { s.destroy(); resolve(ok); };
  s.setTimeout(ms, () => done(false));
  s.once("connect", () => done(true));
  s.once("error", () => done(false));
});

/** The models an OpenAI-compatible server offers, or null if it isn't one. */
export async function probe(baseUrl: string, key?: string): Promise<string[] | null> {
  try {
    const o = await json({ url: baseUrl.replace(/\/$/, "") + "/models", timeoutMs: 4000, headers: key ? { authorization: `Bearer ${key}` } : {} });
    const ids = (o.data ?? o.models ?? []).map((x: any) => x.id ?? x.name ?? x.model).filter((x: any) => typeof x === "string");
    return ids.length ? ids : null;
  } catch { return null; }
}

/** Normalise what a person types ("192.168.1.5", "mybox:11434", "http://x:1234/v1") into candidate base URLs. */
export function candidates(address: string): string[] {
  let a = address.trim();
  if (!a) return [];
  if (!/^https?:\/\//.test(a)) a = "http://" + a;
  const u = new URL(a);
  const ports = u.port ? [Number(u.port)] : PRESETS.map((p) => p.port);
  const tail = u.pathname && u.pathname !== "/" ? u.pathname.replace(/\/$/, "") : "/v1";
  return ports.map((p) => `${u.protocol}//${u.hostname}:${p}${tail}`);
}

export async function scan(opts: { address?: string; network?: boolean }): Promise<Found[]> {
  const urls = new Set<string>();
  if (opts.address) for (const c of candidates(opts.address)) urls.add(c);
  else for (const p of PRESETS) urls.add(`http://127.0.0.1:${p.port}/v1`);
  if (opts.network) {   // only when asked: every address on this server's own /24, on the usual ports
    for (const ifs of Object.values(os.networkInterfaces())) for (const i of ifs ?? []) {
      if (i.family !== "IPv4" || i.internal) continue;
      const base = i.address.split(".").slice(0, 3).join(".");
      for (let h = 1; h < 255; h++) for (const p of PRESETS) urls.add(`http://${base}.${h}:${p.port}/v1`);
    }
  }
  const list = [...urls], open: string[] = [];
  for (let i = 0; i < list.length; i += 128) {           // knock first (fast), then ask only the open ones
    const batch = list.slice(i, i + 128);
    const ok = await Promise.all(batch.map((u) => { const x = new URL(u); return x.protocol === "https:" ? true : portOpen(x.hostname, Number(x.port)); }));
    batch.forEach((u, j) => ok[j] && open.push(u));
  }
  const found: Found[] = [];
  await Promise.all(open.map(async (u) => {
    const ids = await probe(u);
    if (!ids) return;
    const port = Number(new URL(u).port);
    found.push({ baseUrl: u, server: PRESETS.find((p) => p.port === port)?.name ?? "OpenAI-compatible server",
                 models: ids.map((model) => ({ model, ...suggest(model) })) });
  }));
  return found.sort((a, b) => a.baseUrl.localeCompare(b.baseUrl));
}

export class Local {
  file: string;
  keys: string;
  constructor(dataDir: string) {
    this.file = path.join(dataDir, "local.json");
    this.keys = path.join(dataDir, "keys");
    fs.mkdirSync(this.keys, { recursive: true, mode: 0o700 });
  }
  list(): Saved[] { try { return JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { return []; } }
  private save(x: Saved[]) { fs.writeFileSync(this.file, JSON.stringify(x, null, 2), { mode: 0o600 }); }

  add(s: { baseUrl: string; label?: string; key?: string; models: { model: string; roles: Role[] }[] }): Saved {
    const u = new URL(s.baseUrl);
    if (!/^https?:$/.test(u.protocol)) throw new Error("the address must start with http:// or https://");
    const id = "local-" + crypto.randomBytes(3).toString("hex");
    let keyFile: string | undefined;
    if (s.key) { keyFile = path.join(this.keys, `${id}.key`); fs.writeFileSync(keyFile, s.key.trim() + "\n", { mode: 0o600 }); }
    const all = this.list().filter((x) => x.baseUrl !== s.baseUrl.replace(/\/$/, ""));   // re-adding a server replaces it
    const saved: Saved = { id, label: s.label || `${u.hostname === "127.0.0.1" ? "This server" : u.hostname}:${u.port}`, baseUrl: s.baseUrl.replace(/\/$/, ""),
                           keyFile, models: s.models.filter((m) => m.model).slice(0, 50), created: new Date().toISOString() };
    this.save([...all, saved]);
    return saved;
  }

  remove(id: string): boolean {
    const all = this.list(), x = all.find((s) => s.id === id);
    if (!x) return false;
    if (x.keyFile) fs.rmSync(x.keyFile, { force: true });
    this.save(all.filter((s) => s.id !== id));
    return true;
  }

  providers(): { providers: ProviderConf[]; roles: Partial<Record<Role, string[]>> } {
    const providers: ProviderConf[] = [], roles: Partial<Record<Role, string[]>> = {};
    for (const s of this.list()) for (const m of s.models) {
      const id = `${s.id}-${m.model.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40)}`;
      providers.push({ id, label: `${m.model} · ${s.label}`, type: "openai", baseUrl: s.baseUrl, model: m.model, apiKeyFile: s.keyFile,
                       cost: "local", enabled: true, timeoutSec: 600, account: s.id });
      for (const r of m.roles) (roles[r] ??= []).push(id);
    }
    return { providers, roles };
  }
}
