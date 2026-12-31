import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { guessRole, parseJson } from "../src/router.ts";
import { Store } from "../src/store.ts";

test("keyword fallback picks a sensible role", () => {
  assert.equal(guessRole("fix this python error: KeyError"), "code");
  assert.equal(guessRole("what is the latest price of a steam deck"), "research");
  assert.equal(guessRole("plan a strategy for paying off debt"), "reason");
  assert.equal(guessRole("say hi"), "quick");
});

test("router JSON is found inside fences and chatter", () => {
  assert.deepEqual(parseJson('Sure!\n```json\n{"tasks":[{"role":"quick","prompt":"x"}]}\n```'), { tasks: [{ role: "quick", prompt: "x" }] });
  assert.equal(parseJson("no json here"), null);
});

test("pairing codes work once and tokens are stored hashed", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-"));
  const s = new Store(dir);
  const code = s.newPairCode();
  const token = s.pair(code.toLowerCase(), "laptop");
  assert.ok(token?.startsWith("rt_"));
  assert.equal(s.pair(code, "again"), null, "a code works only once");
  assert.equal(s.device(token!)?.name, "laptop");
  const raw = fs.readFileSync(path.join(dir, "roundtable.db")).toString("latin1");
  assert.ok(!raw.includes(token!), "the token itself is never stored");
});

test("usage adds up per provider per day", () => {
  const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), "rt-")));
  s.record("a", 10, 5); s.record("a", 1, 1);
  assert.deepEqual(s.usedToday("a"), { calls: 2, tokens: 17 });
});
