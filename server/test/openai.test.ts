import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "../src/providers.ts";

function fake(streaming: boolean) {
  return http.createServer((req, res) => {
    let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => {
      const b = JSON.parse(body);
      assert.equal(req.headers.authorization, "Bearer sk-test");
      if (b.stream && streaming) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const w of ["Hel", "lo"]) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: w } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 2 } })}\n\n`);
        res.end("data: [DONE]\n\n");
      } else if (b.stream) {
        res.writeHead(400); res.end("streaming not supported");
      } else {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: "Hello" } }], usage: { prompt_tokens: 12, completion_tokens: 2 } }));
      }
    });
  });
}

for (const streaming of [true, false]) {
  test(`OpenAI-compatible provider (${streaming ? "streaming" : "no streaming: falls back"})`, async () => {
    const srv = fake(streaming).listen(0);
    await new Promise((r) => srv.once("listening", r));
    const port = (srv.address() as any).port;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-"));
    const key = path.join(dir, "k"); fs.writeFileSync(key, "sk-test\n", { mode: 0o600 });
    const deltas: string[] = [];
    const r = await run({ id: "t", type: "openai", baseUrl: `http://127.0.0.1:${port}/v1`, model: "m", apiKeyFile: key },
                        { system: "s", prompt: "p", workDir: dir, onDelta: (d) => deltas.push(d) });
    srv.close();
    assert.equal(r.text, "Hello");
    assert.equal(deltas.join(""), "Hello");
    assert.deepEqual([r.tokensIn, r.tokensOut], [12, 2]);
  });
}

test("a key file others can read is refused", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-"));
  const key = path.join(dir, "k"); fs.writeFileSync(key, "sk", { mode: 0o644 });
  await assert.rejects(run({ id: "t", type: "openai", baseUrl: "http://127.0.0.1:9/v1", apiKeyFile: key }, { system: "", prompt: "", workDir: dir }), /chmod 600/);
});
