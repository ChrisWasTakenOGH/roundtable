// One way to call every kind of model: OpenAI-compatible APIs, the Anthropic API, and CLIs logged in to a subscription.
import { run as spawnCli } from "./spawn.ts";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type ProviderConf, secret } from "./config.ts";
import { json, sse } from "./net.ts";

export interface Call {
  system: string;
  prompt: string;
  maxTokens?: number;
  web?: boolean;
  workDir: string;
  onDelta?: (text: string) => void;
  signal?: AbortSignal;
}
export interface Result { text: string; tokensIn: number; tokensOut: number; }

const approx = (s: string) => Math.ceil(s.length / 4);

export async function run(p: ProviderConf, c: Call): Promise<Result> {
  switch (p.type) {
    case "openai": return openai(p, c);
    case "anthropic": return anthropic(p, c);
    case "claude-code": return claudeCode(p, c);
    case "codex": return codex(p, c);
    case "gemini-cli": return geminiCli(p, c);
  }
}

async function openai(p: ProviderConf, c: Call): Promise<Result> {
  const key = secret(p);
  const headers: Record<string, string> = { ...(p.extraHeaders ?? {}) };
  if (key) headers.authorization = `Bearer ${key}`;
  const url = (p.baseUrl ?? "http://127.0.0.1:11434/v1").replace(/\/$/, "") + "/chat/completions";
  const body: any = {
    model: p.model, max_tokens: c.maxTokens ?? 2048, stream: p.stream !== false, stream_options: p.stream !== false ? { include_usage: true } : undefined,
    messages: [{ role: "system", content: c.system }, { role: "user", content: c.prompt }], ...(p.extraBody ?? {}),
  };
  const timeoutMs = (p.timeoutSec ?? 300) * 1000;
  let text = "", tin = 0, tout = 0;
  try {
    if (p.stream === false) throw new Error("no streaming");
    for await (const data of sse({ url, headers, body, caFile: p.caFile, timeoutMs, signal: c.signal })) {
      if (data === "[DONE]") break;
      const o = JSON.parse(data);
      const d = o.choices?.[0]?.delta?.content;
      if (d) { text += d; c.onDelta?.(d); }
      if (o.usage) { tin = o.usage.prompt_tokens ?? tin; tout = o.usage.completion_tokens ?? tout; }
    }
  } catch (e) {
    if (text) throw e;
    void e;
    // some servers and gateways do not stream: ask once more without it
    const o = await json({ url, headers, body: { ...body, stream: false, stream_options: undefined }, caFile: p.caFile, timeoutMs, signal: c.signal });
    text = o.choices?.[0]?.message?.content ?? "";
    c.onDelta?.(text);
    tin = o.usage?.prompt_tokens ?? 0; tout = o.usage?.completion_tokens ?? 0;
  }
  if (!text.trim()) throw new Error("empty reply (a thinking model may have run out of room): passing it on");
  return { text, tokensIn: tin || approx(c.system + c.prompt), tokensOut: tout || approx(text) };
}

async function anthropic(p: ProviderConf, c: Call): Promise<Result> {
  const key = secret(p);
  if (!key) throw new Error(`${p.id}: no API key (apiKeyFile or apiKeyEnv)`);
  let text = "", tin = 0, tout = 0;
  const url = (p.baseUrl ?? "https://api.anthropic.com").replace(/\/$/, "") + "/v1/messages";
  for await (const data of sse({
    url, caFile: p.caFile, timeoutMs: (p.timeoutSec ?? 300) * 1000, signal: c.signal,
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", ...(p.extraHeaders ?? {}) },
    body: { model: p.model, max_tokens: c.maxTokens ?? 2048, stream: true, system: c.system,
            messages: [{ role: "user", content: c.prompt }] },
  })) {
    const o = JSON.parse(data);
    if (o.type === "content_block_delta" && o.delta?.type === "text_delta") { text += o.delta.text; c.onDelta?.(o.delta.text); }
    if (o.type === "message_start") tin = o.message?.usage?.input_tokens ?? 0;
    if (o.type === "message_delta") tout = o.usage?.output_tokens ?? tout;
    if (o.type === "error") throw new Error(o.error?.message ?? "Anthropic API error");
  }
  return { text, tokensIn: tin, tokensOut: tout };
}

/** Run a CLI and hand each stdout line to `line`. The prompt goes in on stdin or as the last argument. */
function cli(cmd: string, args: string[], c: Call, timeoutSec: number, line: (l: string) => void, stdin?: string,
             env: Record<string, string> = {}): Promise<string> {
  fs.mkdirSync(c.workDir, { recursive: true, mode: 0o700 });
  return new Promise((resolve, reject) => {
    const child = spawnCli(cmd, args, { cwd: c.workDir, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1", ...env } });
    let out = "", err = "", buf = "";
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutSec * 1000);
    c.signal?.addEventListener("abort", () => child.kill("SIGTERM"), { once: true });
    child.stdout!.on("data", (d: Buffer) => {
      const s = d.toString("utf8"); out += s; buf += s;
      let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) line(l); }
    });
    child.stderr!.on("data", (d: Buffer) => { err += d.toString("utf8"); if (err.length > 20_000) err = err.slice(-20_000); });
    child.on("error", (e) => { clearTimeout(timer); reject(new Error(`${cmd}: ${e.message}`)); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (buf.trim()) line(buf);
      if (code === 0) resolve(out);
      else reject(new Error(`${path.basename(cmd)} exited ${code}: ${(err || out).trim().slice(-400)}`));
    });
    child.stdin!.end(stdin ?? "");
  });
}

async function claudeCode(p: ProviderConf, c: Call): Promise<Result> {
  // No file, shell or MCP tools: only web search and fetch when the task needs the web. No saved sessions.
  fs.mkdirSync(c.workDir, { recursive: true, mode: 0o700 });
  const sysFile = path.join(c.workDir, `system-${crypto.randomBytes(6).toString("hex")}.txt`);
  fs.writeFileSync(sysFile, c.system, { mode: 0o600 });
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--no-session-persistence",
                "--strict-mcp-config", "--setting-sources", "", "--system-prompt-file", sysFile,
                "--tools", c.web ? "WebSearch,WebFetch" : ""];
  if (c.web) args.push("--allowedTools", "WebSearch,WebFetch");
  if (p.model) args.push("--model", p.model);
  let text = "", final = "", tin = 0, tout = 0, failed = "";
  try { await cli(p.command ?? "claude", args, c, p.timeoutSec ?? 600, (l) => {
    let o: any; try { o = JSON.parse(l); } catch { return; }
    if (o.type === "stream_event" && o.event?.type === "content_block_delta" && o.event.delta?.type === "text_delta") {
      text += o.event.delta.text; c.onDelta?.(o.event.delta.text);
    } else if (o.type === "stream_event" && o.event?.type === "message_start" && text) {
      text += "\n\n"; c.onDelta?.("\n\n");  // a new turn after a web search
    } else if (o.type === "result") {
      final = o.result ?? "";
      if (o.is_error) failed = final || o.subtype || "error";
      const u = o.usage ?? {};
      tin = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      tout = u.output_tokens ?? 0;
    }
  }, c.prompt, p.configDir ? { CLAUDE_CONFIG_DIR: p.configDir } : {}); } finally { fs.rmSync(sysFile, { force: true }); }
  if (failed) throw new Error(`claude: ${failed.slice(0, 300)}`);
  // the result holds the last turn only; streamed text holds every turn. Prefer the final answer when both exist.
  const out = final || text;
  if (!text && out) c.onDelta?.(out);
  return { text: out, tokensIn: tin || approx(c.system + c.prompt), tokensOut: tout || approx(out) };
}

async function codex(p: ProviderConf, c: Call): Promise<Result> {
  const args = ["exec", "--json", "--skip-git-repo-check", "--sandbox", "read-only", "--color", "never", "--ephemeral"];
  if (p.model) args.push("-m", p.model);
  let text = "", tin = 0, tout = 0;
  await cli(p.command ?? "codex", args, c, p.timeoutSec ?? 600, (l) => {
    let o: any; try { o = JSON.parse(l); } catch { return; }
    const item = o.item ?? o.msg;
    if ((o.type === "item.completed" && item?.type === "agent_message") || item?.type === "agent_message") {
      const t = item.text ?? item.message ?? "";
      if (t) { text += (text ? "\n\n" : "") + t; c.onDelta?.((text === t ? "" : "\n\n") + t); }
    }
    const u = o.usage ?? o.msg?.info?.total_token_usage;
    if (u) { tin = u.input_tokens ?? tin; tout = u.output_tokens ?? tout; }
    if (o.type === "error" || o.type === "turn.failed") throw new Error(o.message ?? o.error?.message ?? "codex failed");
  }, `${c.system}\n\n---\n\n${c.prompt}`, p.configDir ? { CODEX_HOME: p.configDir } : {});
  if (!text.trim()) throw new Error("codex gave no answer");
  return { text, tokensIn: tin || approx(c.system + c.prompt), tokensOut: tout || approx(text) };
}

async function geminiCli(p: ProviderConf, c: Call): Promise<Result> {
  const args = ["--output-format", "json"];
  if (p.model) args.push("-m", p.model);
  const out = await cli(p.command ?? "gemini", args, c, p.timeoutSec ?? 600, () => {}, `${c.system}\n\n---\n\n${c.prompt}`);
  let text = out.trim();
  try { text = JSON.parse(out).response ?? text; } catch { /* plain text */ }
  c.onDelta?.(text);
  return { text, tokensIn: approx(c.system + c.prompt), tokensOut: approx(text) };
}
