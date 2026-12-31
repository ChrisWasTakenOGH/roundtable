// Server configuration: every model, login and rule lives here, on the server. Apps only hold a device token.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type Role = "router" | "quick" | "reason" | "code" | "research" | "write";
export const ROLES: Role[] = ["router", "quick", "reason", "code", "research", "write"];

export interface ProviderConf {
  id: string;
  label?: string;
  /** openai: any OpenAI-compatible API (Ollama, LM Studio, vLLM, llama.cpp, OpenAI, OpenRouter, Groq, Gemini, Mistral...)
   *  anthropic: the Anthropic API.  claude-code / codex / gemini-cli: a CLI already logged in to your own subscription. */
  type: "openai" | "anthropic" | "claude-code" | "codex" | "gemini-cli";
  model?: string;
  baseUrl?: string;
  /** Secrets are never written in this file: name a file (mode 600) or an environment variable. */
  apiKeyFile?: string;
  apiKeyEnv?: string;
  caFile?: string;
  /** Path to the CLI binary for CLI providers. */
  command?: string;
  /** "local" costs nothing, "subscription" spends a plan's limits, "metered" spends money. Used for routing order. */
  cost?: "local" | "subscription" | "metered";
  /** Can search the web (research role). */
  web?: boolean;
  limits?: { callsPerDay?: number; tokensPerDay?: number };
  timeoutSec?: number;
  extraHeaders?: Record<string, string>;
  /** openai: false for servers that cannot stream (the request is then made once, without streaming). */
  stream?: boolean;
  /** openai: extra fields merged into every request, e.g. {"chat_template_kwargs": {"enable_thinking": false}}. */
  extraBody?: Record<string, unknown>;
  enabled?: boolean;
  /** CLI providers: the folder holding this account's login (set for accounts connected from the app). */
  configDir?: string;
  account?: string;
}

export interface SpaceConf { id: string; label: string; notes?: string; }

export interface Config {
  name: string;
  listen: { host: string; port: number; tls?: { certFile: string; keyFile: string } };
  dataDir: string;
  providers: ProviderConf[];
  /** For each role, providers to try in order. The first one that is enabled, healthy and under its limits is used. */
  roles: Partial<Record<Role, string[]>>;
  spaces: SpaceConf[];
  maxTasks: number;
}

export function configPath(): string {
  return process.env.ROUNDTABLE_CONFIG ?? path.join(os.homedir(), ".config", "roundtable", "server.json");
}

const expand = (p: string) => p.replace(/^~(?=\/|$)/, os.homedir());

export function load(file = configPath()): Config {
  // no config yet: start empty and listen on the network. Models and accounts can all be added from the app.
  const raw = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { listen: { host: "0.0.0.0", port: 7330 } };
  const c: Config = {
    name: raw.name ?? "Roundtable",
    listen: { host: raw.listen?.host ?? "127.0.0.1", port: raw.listen?.port ?? 7330, tls: raw.listen?.tls },
    dataDir: expand(raw.dataDir ?? "~/.local/share/roundtable"),
    providers: (raw.providers ?? []).map((p: ProviderConf) => ({
      enabled: true, cost: p.type === "openai" && /localhost|127\.0\.0\.1|192\.168\.|10\.|\.lan\b/.test(p.baseUrl ?? "") ? "local" : "subscription",
      ...p,
      apiKeyFile: p.apiKeyFile && expand(p.apiKeyFile), caFile: p.caFile && expand(p.caFile), command: p.command && expand(p.command),
    })),
    roles: raw.roles ?? {},
    spaces: raw.spaces?.length ? raw.spaces : [{ id: "general", label: "General" }],
    maxTasks: raw.maxTasks ?? 4,
  };
  if (c.listen.tls) c.listen.tls = { certFile: expand(c.listen.tls.certFile), keyFile: expand(c.listen.tls.keyFile) };
  const ids = new Set<string>();
  for (const p of c.providers) {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(p.id)) throw new Error(`provider id "${p.id}": use lowercase letters, digits, - and _`);
    if (ids.has(p.id)) throw new Error(`provider id "${p.id}" is used twice`);
    ids.add(p.id);
  }
  for (const [role, list] of Object.entries(c.roles)) {
    if (!ROLES.includes(role as Role)) throw new Error(`unknown role "${role}" (roles: ${ROLES.join(", ")})`);
    for (const id of list ?? []) if (!ids.has(id)) throw new Error(`role ${role}: no provider "${id}"`);
  }
  return c;
}

export function secret(p: ProviderConf): string | undefined {
  if (p.apiKeyFile) {
    const st = fs.statSync(p.apiKeyFile);
    if (process.platform !== "win32" && st.mode & 0o077) throw new Error(`${p.id}: key file must not be readable by others (chmod 600)`);
    return fs.readFileSync(p.apiKeyFile, "utf8").trim();
  }
  if (p.apiKeyEnv) return process.env[p.apiKeyEnv];
  return undefined;
}
