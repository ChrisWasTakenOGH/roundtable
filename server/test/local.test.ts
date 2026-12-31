import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { candidates, probe, scan, suggest, Local } from "../src/local.ts";

test("roles are suggested from the model name", () => {
  assert.deepEqual(suggest("llama3.2:3b").roles, ["router", "quick"]);
  assert.deepEqual(suggest("qwen2.5:14b-instruct").roles, ["quick", "write"]);
  assert.deepEqual(suggest("llama3.3:70b").roles, ["reason", "write"]);
  assert.deepEqual(suggest("qwen2.5-coder:7b").roles, ["code"]);
  assert.deepEqual(suggest("nomic-embed-text").roles, []);
});

test("typed addresses become base URLs", () => {
  assert.deepEqual(candidates("192.168.1.5:11434"), ["http://192.168.1.5:11434/v1"]);
  assert.equal(candidates("mybox").length, 8);
  assert.ok(candidates("https://x.example/api/v1/").every((u) => u.startsWith("https://x.example:") && u.endsWith("/api/v1")));
});

test("a running OpenAI-compatible server is found and its models listed", async () => {
  const srv = http.createServer((req, res) => {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ data: [{ id: "llama3.2:3b" }, { id: "qwen2.5:32b" }] })); }
    else { res.writeHead(404); res.end(); }
  }).listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as any).port;
  assert.deepEqual(await probe(`http://127.0.0.1:${port}/v1`), ["llama3.2:3b", "qwen2.5:32b"]);
  const found = await scan({ address: `127.0.0.1:${port}` });
  srv.close();
  assert.equal(found.length, 1);
  assert.deepEqual(found[0].models.map((m) => m.roles), [["router", "quick"], ["reason", "write"]]);
});

test("saved local models become free seats; keys are kept in 600 files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-"));
  const l = new Local(dir);
  const s = l.add({ baseUrl: "http://10.0.0.9:11434/v1/", key: "sk-local", models: [{ model: "llama3.2:3b", roles: ["quick"] }] });
  const { providers, roles } = l.providers();
  assert.equal(providers[0].cost, "local");
  assert.deepEqual(roles.quick, [providers[0].id]);
  assert.equal(fs.statSync(s.keyFile!).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(path.join(dir, "local.json"), "utf8").includes("sk-local"));
  assert.ok(l.remove(s.id) && !fs.existsSync(s.keyFile!));
});
