// Small HTTP(S) client on node:http/https, so a private CA can be pinned per provider (fetch cannot take one).
import http from "node:http";
import https from "node:https";
import fs from "node:fs";

export interface Req {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  caFile?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function open(r: Req): Promise<http.IncomingMessage> {
  const u = new URL(r.url);
  const lib = u.protocol === "https:" ? https : http;
  const data = r.body === undefined ? undefined : Buffer.from(JSON.stringify(r.body));
  const headers: Record<string, string> = { "content-type": "application/json", ...(r.headers ?? {}) };
  if (data) headers["content-length"] = String(data.length);
  return new Promise((resolve, reject) => {
    const req = lib.request(u, {
      method: r.method ?? (data ? "POST" : "GET"), headers,
      ca: r.caFile ? fs.readFileSync(r.caFile) : undefined,
      timeout: r.timeoutMs ?? 120_000, signal: r.signal,
    }, resolve);
    req.on("timeout", () => req.destroy(new Error(`timed out after ${r.timeoutMs ?? 120_000} ms`)));
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

async function readAll(res: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of res) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export async function json<T = any>(r: Req): Promise<T> {
  const res = await open(r);
  const text = await readAll(res);
  if ((res.statusCode ?? 500) >= 400) throw new Error(`HTTP ${res.statusCode}: ${text.slice(0, 300)}`);
  return JSON.parse(text) as T;
}

/** Server-sent events from a streaming API: yields each `data:` payload (already joined across lines). */
export async function* sse(r: Req): AsyncGenerator<string> {
  const res = await open(r);
  if ((res.statusCode ?? 500) >= 400) throw new Error(`HTTP ${res.statusCode}: ${(await readAll(res)).slice(0, 300)}`);
  let buf = "";
  for await (const chunk of res) {
    buf += (chunk as Buffer).toString("utf8");
    let i: number;
    while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i).replace(/^\r?\n\r?\n/, "");
      const data = block.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
      if (data) yield data;
    }
  }
}
