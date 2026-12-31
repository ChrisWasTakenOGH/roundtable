#!/usr/bin/env node
// Roundtable server.  roundtable-server serve | pair | devices | revoke <id> | check | ask "<prompt>"
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { configPath, load, ROLES } from "./config.ts";
import { type Ask, type Event, Table } from "./router.ts";
import { Store } from "./store.ts";
import { KINDS, type Kind } from "./accounts.ts";
import { scan, probe, suggest } from "./local.ts";

const VERSION = "0.1.0";
const cfg = load();
const store = new Store(cfg.dataDir);
const table = new Table(cfg, store);
const [cmd = "serve", ...args] = process.argv.slice(2);

function send(res: http.ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function body(req: http.IncomingMessage): Promise<any> {
  let s = "";
  for await (const c of req) { s += c; if (s.length > 1_000_000) throw new Error("request too large"); }
  return s ? JSON.parse(s) : {};
}

const pairTries = new Map<string, number[]>();
function tooMany(ip: string) {  // pairing: at most 5 tries a minute from one address
  const now = Date.now(), list = (pairTries.get(ip) ?? []).filter((t) => now - t < 60_000);
  list.push(now); pairTries.set(ip, list);
  return list.length > 5;
}

function providersView() {
  const { providers, roles } = table.all();
  return providers.map((p) => ({
    id: p.id, label: p.label ?? p.id, type: p.type, model: p.model ?? null, cost: p.cost, web: !!p.web, enabled: p.enabled !== false,
    roles: ROLES.filter((r) => roles[r]?.includes(p.id)), today: store.usedToday(p.id), limits: p.limits ?? {}, account: p.account ?? null,
    underLimit: table.underLimit(p),
  }));
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? "/", "http://x");
  const p = url.pathname;
  if (p === "/api/health") return send(res, 200, { ok: true, name: cfg.name, version: VERSION });
  if (p === "/api/pair" && req.method === "POST") {
    if (tooMany(req.socket.remoteAddress ?? "?")) return send(res, 429, { error: "too many tries, wait a minute" });
    const b = await body(req);
    const token = store.pair(String(b.code ?? ""), String(b.name ?? "device"));
    return token ? send(res, 200, { token, name: cfg.name }) : send(res, 403, { error: "that code is wrong or expired" });
  }
  const auth = req.headers.authorization ?? "";
  const dev = auth.startsWith("Bearer ") ? store.device(auth.slice(7)) : undefined;
  if (!dev) return send(res, 401, { error: "not paired" });

  if (p === "/api/me") return send(res, 200, { device: dev, name: cfg.name, version: VERSION, spaces: cfg.spaces.map(({ id, label }) => ({ id, label })) });
  if (p === "/api/providers") return send(res, 200, { providers: providersView(), roles: table.all().roles });
  if (p === "/api/accounts" && req.method === "GET") {
    const list = await Promise.all(table.accounts.list().map(async (a) => ({ id: a.id, kind: a.kind, label: a.label, created: a.created,
                                                                               connected: await table.accounts.status(a) })));
    return send(res, 200, { accounts: list, kinds: Object.entries(KINDS).map(([id, k]) => ({ id, name: k.name, how: k.how })) });
  }
  if (p === "/api/accounts" && req.method === "POST") {
    const b = await body(req);
    if (!(b.kind in KINDS)) return send(res, 400, { error: "unknown account kind" });
    try { return send(res, 200, await table.accounts.start(b.kind as Kind, String(b.label ?? "").slice(0, 40))); }
    catch (e) { return send(res, 502, { error: (e as Error).message }); }
  }
  if (p === "/api/local" && req.method === "GET") return send(res, 200, { servers: table.local.list().map(({ keyFile, ...s }) => ({ ...s, hasKey: !!keyFile })) });
  if (p === "/api/local/scan" && req.method === "POST") {
    const b = await body(req);
    return send(res, 200, { found: await scan({ address: typeof b.address === "string" ? b.address : undefined, network: b.network === true }) });
  }
  if (p === "/api/local" && req.method === "POST") {
    const b = await body(req);
    const models = Array.isArray(b.models) ? b.models.map((m: any) => ({ model: String(m.model ?? ""),
      roles: (Array.isArray(m.roles) ? m.roles : suggest(String(m.model ?? "")).roles).filter((r: string) => ROLES.includes(r as any)) })) : [];
    if (!models.length) return send(res, 400, { error: "pick at least one model" });
    const ids = await probe(String(b.baseUrl ?? ""), typeof b.key === "string" && b.key ? b.key : undefined);
    if (!ids) return send(res, 400, { error: "no model server answered at that address" });
    try { return send(res, 200, { saved: table.local.add({ baseUrl: String(b.baseUrl), label: String(b.label ?? "").slice(0, 40), key: b.key || undefined, models }) }); }
    catch (e) { return send(res, 400, { error: (e as Error).message }); }
  }
  const lm = p.match(/^\/api\/local\/(local-[0-9a-f]{6})$/);
  if (lm && req.method === "DELETE") return send(res, table.local.remove(lm[1]) ? 200 : 404, {});
  const am = p.match(/^\/api\/accounts\/([a-z]+-[0-9a-f]{6})(\/code|\/login)?$/);
  if (am && am[2] === "/code" && req.method === "POST") {
    const b = await body(req);
    return table.accounts.paste(am[1], String(b.code ?? "")) ? send(res, 200, {}) : send(res, 409, { error: "that sign-in is not waiting for a code" });
  }
  if (am && am[2] === "/login") return send(res, 200, table.accounts.login(am[1]) ?? { state: "unknown" });
  if (am && !am[2] && req.method === "DELETE") {
    const pending = table.accounts.login(am[1])?.state === "waiting";
    table.accounts.cancel(am[1]);
    return send(res, table.accounts.remove(am[1]) || pending ? 200 : 404, {});
  }
  if (p === "/api/usage") return send(res, 200, { usage: store.usage(Number(url.searchParams.get("days") ?? 7)) });
  if (p === "/api/threads" && req.method === "GET") return send(res, 200, { threads: store.threads(url.searchParams.get("space") ?? undefined) });
  const m = p.match(/^\/api\/threads\/([0-9a-f-]{36})$/);
  if (m && req.method === "GET") return store.thread(m[1]) ? send(res, 200, { thread: store.thread(m[1]), messages: store.messages(m[1]) }) : send(res, 404, { error: "no such thread" });
  if (m && req.method === "DELETE") return send(res, store.deleteThread(m[1]) ? 200 : 404, {});

  if (p === "/api/ask" && req.method === "POST") {
    const b = await body(req);
    const prompt = String(b.prompt ?? "").trim();
    if (!prompt) return send(res, 400, { error: "empty prompt" });
    const space = cfg.spaces.some((s) => s.id === b.space) ? b.space : cfg.spaces[0].id;
    let thread = typeof b.thread === "string" && store.thread(b.thread) ? b.thread : null;
    const history = thread ? store.messages(thread).map((x) => ({ role: x.role, text: x.text })) : [];
    thread ??= store.newThread(space, prompt.split("\n")[0]);
    const ask: Ask = { prompt, space, history, mode: ["fast", "deep"].includes(b.mode) ? b.mode : "auto",
                       only: typeof b.only === "string" && table.provider(b.only) ? b.only : undefined };
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    const ctl = new AbortController();
    res.on("close", () => { if (!res.writableFinished) ctl.abort(); });
    const emit = (e: Event) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(e)}\n\n`); };
    const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
    emit({ type: "thread", id: thread });
    store.add(thread, "user", prompt);
    try {
      const out = await table.ask(ask, emit, ctl.signal);
      store.add(thread, "assistant", out.text, out.meta);
    } catch (e) {
      emit({ type: "error", error: (e as Error).message });
    } finally {
      clearInterval(ping);
      res.end();
    }
    return;
  }
  send(res, 404, { error: "not found" });
}

async function main() {
  if (cmd === "serve") {
    const h = (req: http.IncomingMessage, res: http.ServerResponse) =>
      handle(req, res).catch((e) => { if (!res.headersSent) send(res, 500, { error: String(e.message ?? e) }); else res.end(); });
    const tls = cfg.listen.tls;
    const srv = tls ? https.createServer({ cert: fs.readFileSync(tls.certFile), key: fs.readFileSync(tls.keyFile) }, h) : http.createServer(h);
    srv.requestTimeout = 0;
    srv.listen(cfg.listen.port, cfg.listen.host, () =>
      console.log(`${cfg.name} ${VERSION} on ${tls ? "https" : "http"}://${cfg.listen.host}:${cfg.listen.port} (config ${configPath()})`));
  } else if (cmd === "pair") {
    console.log(`Pairing code (works once, for 10 minutes): ${store.newPairCode()}`);
  } else if (cmd === "devices") {
    console.table(store.devices());
  } else if (cmd === "revoke") {
    console.log(store.revoke(Number(args[0])) ? "revoked" : "no such device");
  } else if (cmd === "check") {
    for (const p of table.all().providers) {
      const t0 = Date.now();
      try {
        const r = await table.call(p, { system: "Reply with exactly: ok", prompt: "Say ok.", maxTokens: 600 });
        console.log(`✓ ${p.id.padEnd(16)} ${String(Date.now() - t0).padStart(6)} ms  ${r.text.trim().slice(0, 40)}`);
      } catch (e) {
        console.log(`✗ ${p.id.padEnd(16)} ${(e as Error).message.slice(0, 160)}`);
      }
    }
  } else if (cmd === "plan") {
    const pl = await table.plan({ prompt: args.join(" "), space: cfg.spaces[0].id, history: [], mode: "auto" });
    console.log(`${pl.by}: ${pl.tasks.map((t) => t.role).join(", ")} | ${pl.why}`);
  } else if (cmd === "ask") {
    const out = await table.ask({ prompt: args.join(" "), space: cfg.spaces[0].id, history: [], mode: "auto" }, (e) => {
      if (e.type === "plan") console.error(`plan (${e.plan.by}): ${e.plan.tasks.map((t) => t.role).join(", ")}: ${e.plan.why}`);
      if (e.type === "task.start") console.error(`  ${e.id} ${e.role} -> ${e.provider}`);
      if (e.type === "task.retry") console.error(`  ${e.id} ${e.provider} failed: ${e.error}`);
    });
    console.log(out.text);
  } else {
    console.error("usage: roundtable-server serve | pair | devices | revoke <id> | check | ask <prompt>");
    process.exit(2);
  }
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
