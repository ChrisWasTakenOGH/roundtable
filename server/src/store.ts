// Everything the server remembers, in one SQLite file: devices, pairing codes, threads, messages and usage.
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const today = () => new Date().toISOString().slice(0, 10);

export class Store {
  db: DatabaseSync;
  constructor(dir: string) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path.join(dir, "roundtable.db"));
    this.db.exec(`
      pragma journal_mode = wal;
      create table if not exists devices (id integer primary key, name text not null, token_sha256 text unique not null,
        created text not null, last_seen text);
      create table if not exists pairing (code_sha256 text primary key, expires integer not null);
      create table if not exists threads (id text primary key, space text not null, title text not null, created text not null,
        updated text not null);
      create table if not exists messages (id integer primary key, thread text not null, role text not null, text text not null,
        meta text, created text not null);
      create table if not exists usage (day text not null, provider text not null, calls integer not null default 0,
        tokens_in integer not null default 0, tokens_out integer not null default 0, primary key (day, provider));
    `);
  }

  // -- pairing: a short code shown on the server, typed once in the app, swapped for a long device token
  newPairCode(minutes = 10): string {
    const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    const bytes = crypto.randomBytes(8);
    const code = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
    this.db.prepare("delete from pairing where expires < ?").run(Date.now());
    this.db.prepare("insert into pairing values (?, ?)").run(sha256(code), Date.now() + minutes * 60_000);
    return code.slice(0, 4) + "-" + code.slice(4);
  }

  pair(code: string, name: string): string | null {
    const h = sha256(code.toUpperCase().replace(/[^A-Z0-9]/g, ""));
    const row = this.db.prepare("select expires from pairing where code_sha256 = ?").get(h) as { expires: number } | undefined;
    this.db.prepare("delete from pairing where code_sha256 = ? or expires < ?").run(h, Date.now());
    if (!row || row.expires < Date.now()) return null;
    const token = "rt_" + crypto.randomBytes(32).toString("base64url");
    this.db.prepare("insert into devices (name, token_sha256, created) values (?, ?, ?)")
      .run(name.slice(0, 60) || "device", sha256(token), new Date().toISOString());
    return token;
  }

  device(token: string): { id: number; name: string } | undefined {
    const d = this.db.prepare("select id, name from devices where token_sha256 = ?").get(sha256(token)) as any;
    if (d) this.db.prepare("update devices set last_seen = ? where id = ?").run(new Date().toISOString(), d.id);
    return d;
  }

  devices() { return this.db.prepare("select id, name, created, last_seen from devices order by id").all(); }
  revoke(id: number) { return this.db.prepare("delete from devices where id = ?").run(id).changes > 0; }

  // -- threads
  thread(id: string) { return this.db.prepare("select * from threads where id = ?").get(id) as any; }
  newThread(space: string, title: string): string {
    const id = crypto.randomUUID(), now = new Date().toISOString();
    this.db.prepare("insert into threads values (?, ?, ?, ?, ?)").run(id, space, title.slice(0, 120), now, now);
    return id;
  }
  threads(space?: string, limit = 50) {
    return space
      ? this.db.prepare("select * from threads where space = ? order by updated desc limit ?").all(space, limit)
      : this.db.prepare("select * from threads order by updated desc limit ?").all(limit);
  }
  add(thread: string, role: "user" | "assistant", text: string, meta?: unknown) {
    const now = new Date().toISOString();
    this.db.prepare("insert into messages (thread, role, text, meta, created) values (?, ?, ?, ?, ?)")
      .run(thread, role, text, meta ? JSON.stringify(meta) : null, now);
    this.db.prepare("update threads set updated = ? where id = ?").run(now, thread);
  }
  messages(thread: string) {
    return (this.db.prepare("select role, text, meta, created from messages where thread = ? order by id").all(thread) as any[])
      .map((m) => ({ ...m, meta: m.meta ? JSON.parse(m.meta) : null }));
  }
  deleteThread(id: string) {
    this.db.prepare("delete from messages where thread = ?").run(id);
    return this.db.prepare("delete from threads where id = ?").run(id).changes > 0;
  }

  // -- usage, per provider per day (UTC)
  record(provider: string, tokensIn: number, tokensOut: number) {
    this.db.prepare(`insert into usage values (?, ?, 1, ?, ?) on conflict (day, provider) do update set
      calls = calls + 1, tokens_in = tokens_in + excluded.tokens_in, tokens_out = tokens_out + excluded.tokens_out`)
      .run(today(), provider, Math.round(tokensIn), Math.round(tokensOut));
  }
  usedToday(provider: string): { calls: number; tokens: number } {
    const r = this.db.prepare("select calls, tokens_in + tokens_out t from usage where day = ? and provider = ?")
      .get(today(), provider) as any;
    return { calls: r?.calls ?? 0, tokens: r?.t ?? 0 };
  }
  usage(days = 7) {
    const since = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
    return this.db.prepare("select * from usage where day >= ? order by day, provider").all(since);
  }
}
