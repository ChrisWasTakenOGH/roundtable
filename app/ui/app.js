import { md } from "./md.js";

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const state = { space: "general", thread: null, mode: "auto", busy: false, providers: [], spaces: [] };
const ROLE = { quick: "Quick", reason: "Reasoning", code: "Code", research: "Research", write: "Writer", router: "Router" };

async function applyTheme() {
  const t = await rt.theme();
  const r = document.documentElement.style;
  for (const [k, v] of Object.entries(t.colors)) r.setProperty(`--${k}`, v);
  for (const [k, v] of Object.entries(t.fonts ?? {})) r.setProperty(`--font-${k}`, v);
  r.setProperty("--radius", `${t.radius ?? 10}px`);
  document.body.classList.toggle("dots", !!t.dots);
}

async function api(method, path, body) {
  const r = await rt.api(method, path, body);
  if (r.status === 401) { show("pairing"); throw new Error("not paired"); }
  if (r.status >= 400) throw new Error(r.body?.error || `error ${r.status}`);
  return r.body;
}

function show(which) {
  $("#pairing").hidden = which !== "pairing";
  $("#main").hidden = which === "pairing";
}
function view(name) {
  for (const v of ["chat", "models", "settings", "accounts"]) $(`#view-${v}`).hidden = v !== name;
  if (name === "models") loadModels();
  if (name === "accounts") { loadAccounts(); loadLocal(); }
  if (name === "settings") loadSettings();
}

// ---------- pairing
$("#pair-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#pair-error").textContent = "";
  try {
    await rt.pair($("#pair-server").value.trim(), $("#pair-code").value.trim());
    await start();
  } catch (err) { $("#pair-error").textContent = String(err.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""); }
});

$("#use-here").onclick = async () => {
  $("#pair-error").textContent = ""; $("#use-here").disabled = true; $("#use-here").textContent = "Starting…";
  try { await rt.useThisComputer(false); await start(); if (!state.providers.length) view("accounts"); }
  catch (err) { $("#pair-error").textContent = String(err.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""); }
  finally { $("#use-here").disabled = false; $("#use-here").textContent = "Use this computer"; }
};

// ---------- rail
function renderSpaces() {
  const nav = $("#spaces"); nav.replaceChildren();
  for (const s of state.spaces) {
    const b = el("button", "space" + (s.id === state.space ? " on" : ""), s.label);
    b.type = "button";
    b.onclick = () => { state.space = s.id; newThread(); renderSpaces(); loadThreads(); };
    nav.append(b);
  }
  $("#space-chip").textContent = state.spaces.find((s) => s.id === state.space)?.label ?? "";
}

async function loadThreads() {
  const { threads } = await api("GET", `/api/threads?space=${encodeURIComponent(state.space)}`);
  const nav = $("#threads"); nav.replaceChildren();
  if (!threads.length) nav.append(el("div", "dim small", "Nothing here yet."));
  for (const t of threads) {
    const b = el("button", "thread" + (t.id === state.thread ? " on" : ""), t.title);
    b.type = "button"; b.title = t.title;
    b.onclick = () => openThread(t.id);
    nav.append(b);
  }
}

function newThread() {
  state.thread = null;
  $("#log").replaceChildren();
  $("#empty").hidden = false;
  view("chat");
  $("#prompt").focus();
  loadThreads().catch(() => {});
}

async function openThread(id) {
  const { messages } = await api("GET", `/api/threads/${id}`);
  state.thread = id;
  view("chat");
  $("#log").replaceChildren();
  $("#empty").hidden = true;
  for (const m of messages) {
    if (m.role === "user") addQuestion(m.text);
    else {
      const turn = addTurn();
      if (m.meta?.plan) renderPlan(turn, m.meta.plan, m.meta.tasks);
      setAnswer(turn, m.text, m.meta);
    }
  }
  loadThreads();
  scroll(true);
}

// ---------- chat
function addQuestion(text) {
  const q = el("div", "q");
  q.append(el("div", "q-text", text));
  $("#log").append(q);
}

function addTurn() {
  const turn = el("article", "turn");
  turn.innerHTML = `<div class="table-strip"><div class="strip-head"><span class="dot live"></span><span class="strip-title">Reading your question…</span></div>
    <div class="seats-row"></div></div><div class="answer md"></div><div class="foot dim small"></div>`;
  $("#log").append(turn);
  return turn;
}

function seat(turn, id) {
  let s = turn.querySelector(`.seat[data-id="${id}"]`);
  if (!s) {
    s = el("details", "seat"); s.dataset.id = id;
    s.innerHTML = `<summary><span class="dot"></span><span class="role"></span><span class="who"></span><span class="meta"></span></summary><div class="work md"></div>`;
    turn.querySelector(".seats-row").append(s);
  }
  return s;
}

function renderPlan(turn, plan, done) {
  const n = plan.tasks.length;
  turn.querySelector(".strip-title").textContent = n === 1
    ? `One seat at the table${plan.why ? ` · ${plan.why}` : ""}`
    : `${n} seats at the table${plan.why ? ` · ${plan.why}` : ""}`;
  for (const t of plan.tasks) {
    const s = seat(turn, t.id);
    s.querySelector(".role").textContent = ROLE[t.role] ?? t.role;
    s.title = t.prompt;
    const d = done?.find((x) => x.id === t.id);
    if (d) { finishSeat(s, d.provider, d); if (d.text) { s.querySelector(".work").innerHTML = md(d.text); wireCode(s); } }
  }
  if (done) turn.querySelector(".strip-head .dot").classList.remove("live");
}

function label(id) { return state.providers.find((p) => p.id === id)?.label ?? id; }
function finishSeat(s, provider, d) {
  s.classList.add(d.error ? "failed" : "done");
  s.dataset.tok = String((d.tokensIn ?? 0) + (d.tokensOut ?? 0));
  s.querySelector(".who").textContent = d.error ? "no model free" : label(provider);
  s.querySelector(".meta").textContent = d.error ? d.error.slice(0, 80) : `${fmt(d.tokensIn + d.tokensOut)} tok · ${(d.ms / 1000).toFixed(1)} s`;
}
const fmt = (n) => n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n ?? 0);

function setAnswer(turn, text, meta) {
  const a = turn.querySelector(".answer");
  a.innerHTML = md(text);
  wireCode(a);
  if (meta) {
    const total = (meta.tasks ?? []).reduce((s, t) => s + (t.tokensIn ?? 0) + (t.tokensOut ?? 0), 0);
    turn.querySelector(".foot").textContent = `${meta.by && meta.plan?.join ? `Joined by ${label(meta.by)} · ` : ""}${fmt(total)} tokens · ${((meta.ms ?? 0) / 1000).toFixed(1)} s`;
  }
}

function wireCode(root) {
  for (const b of root.querySelectorAll("pre .copy")) b.onclick = () => {
    navigator.clipboard.writeText(b.nextElementSibling.textContent); b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1200);
  };
  for (const a of root.querySelectorAll("a[href]")) a.onclick = (e) => { e.preventDefault(); rt.open(a.href); };
}

function scroll(force) {
  const log = $("#log");
  if (force || log.scrollHeight - log.scrollTop - log.clientHeight < 160) log.scrollTop = log.scrollHeight;
}

const turns = new Map();
rt.onAsk(({ id, ev }) => {
  const t = turns.get(id); if (!t) return;
  const { turn } = t;
  switch (ev.type) {
    case "thread": state.thread = ev.id; break;
    case "plan": renderPlan(turn, ev.plan); break;
    case "task.start": {
      const s = seat(turn, ev.id); s.classList.add("working"); s.classList.remove("failed");
      s.querySelector(".who").textContent = ev.label; s.querySelector(".meta").textContent = "working…"; t.work[ev.id] = ""; break;
    }
    case "task.delta": {
      t.work[ev.id] = (t.work[ev.id] ?? "") + ev.text;
      const s = seat(turn, ev.id); s.querySelector(".work").innerHTML = md(t.work[ev.id]);
      if (!t.joining && Object.keys(t.work).length === 1) { turn.querySelector(".answer").innerHTML = md(t.work[ev.id]); scroll(); }
      break;
    }
    case "task.retry": seat(turn, ev.id).querySelector(".meta").textContent = `${label(ev.provider)} busy, passing it on…`; break;
    case "task.done": {
      const s = seat(turn, ev.id); s.classList.remove("working");
      finishSeat(s, ev.provider, ev); s.querySelector(".work").innerHTML = md(ev.text); wireCode(s); break;
    }
    case "task.error": { const s = seat(turn, ev.id); s.classList.remove("working"); finishSeat(s, "", { error: ev.error }); break; }
    case "answer.start": t.joining = true; t.answer = ""; turn.querySelector(".strip-title").textContent += ` · joining with ${ev.label}`; break;
    case "answer.delta": t.answer += ev.text; turn.querySelector(".answer").innerHTML = md(t.answer); scroll(); break;
    case "answer.done": setAnswer(turn, ev.text); t.by = ev.provider; t.joinTok = (ev.tokensIn ?? 0) + (ev.tokensOut ?? 0); break;
    case "done": {
      turn.querySelector(".strip-head .dot").classList.remove("live");
      const tok = [...turn.querySelectorAll(".seat")].reduce((s, x) => s + Number(x.dataset.tok ?? 0), 0) + (t.joinTok ?? 0);
      turn.querySelector(".foot").textContent = `${t.joining && t.by ? `Joined by ${label(t.by)} · ` : ""}${fmt(tok)} tokens · ${(ev.ms / 1000).toFixed(1)} s`;
      break;
    }
    case "error":
      turn.querySelector(".strip-head .dot").classList.remove("live");
      turn.querySelector(".answer").replaceChildren(el("p", "error", ev.error)); break;
  }
});

async function ask(prompt) {
  if (state.busy || !prompt.trim()) return;
  state.busy = true; $("#send").disabled = true;
  $("#empty").hidden = true;
  addQuestion(prompt);
  const turn = addTurn();
  scroll(true);
  const id = crypto.randomUUID();
  turns.set(id, { turn, work: {}, answer: "", joining: false });
  try {
    await rt.ask(id, { prompt, thread: state.thread, space: state.space, mode: state.mode, only: $("#only").value || undefined });
  } catch (e) {
    turn.querySelector(".answer").replaceChildren(el("p", "error", "Could not reach the server: " + (e.message ?? e)));
  } finally {
    setTimeout(() => turns.delete(id), 10_000);  // events can still be in flight when the call returns
    state.busy = false; $("#send").disabled = false;
    loadThreads().catch(() => {});
  }
}

const prompt = $("#prompt");
prompt.addEventListener("input", () => { prompt.style.height = "auto"; prompt.style.height = Math.min(prompt.scrollHeight, 260) + "px"; });
prompt.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("#composer").requestSubmit(); }
});
$("#composer").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = prompt.value; prompt.value = ""; prompt.style.height = "auto";
  ask(v);
});
for (const b of document.querySelectorAll(".seg button")) b.onclick = () => {
  state.mode = b.dataset.mode;
  for (const x of document.querySelectorAll(".seg button")) x.classList.toggle("on", x === b);
};
$("#new").onclick = newThread;
$("#m-new").onclick = newThread;
$("#m-menu").onclick = () => document.body.classList.toggle("rail-open");
$("#main").addEventListener("click", (e) => { if (e.target.closest(".rail button")) document.body.classList.remove("rail-open"); });
$("#nav-models").onclick = () => view("models");
$("#nav-accounts").onclick = () => view("accounts");
$("#nav-settings").onclick = () => view("settings");
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey && e.key.toLowerCase() === "n") { e.preventDefault(); newThread(); }
  if (e.key === "Escape") view("chat");
});

// ---------- models page
async function loadModels() {
  const { providers } = await api("GET", "/api/providers");
  state.providers = providers;
  const box = $("#providers"); box.replaceChildren();
  for (const p of providers) {
    const c = el("div", "card provider" + (p.enabled ? "" : " off"));
    const lim = p.limits.callsPerDay ? `${p.today.calls} / ${p.limits.callsPerDay} calls` : `${p.today.calls} calls`;
    const pct = p.limits.callsPerDay ? Math.min(100, (100 * p.today.calls) / p.limits.callsPerDay) : 0;
    c.innerHTML = `<div class="row"><b></b><span class="cost"></span></div><div class="dim small kind"></div><div class="roles"></div>
      <div class="bar"><i></i></div><div class="dim small use"></div>`;
    c.querySelector("b").textContent = p.label;
    c.querySelector(".cost").textContent = !p.enabled ? "off" : { local: "local · free", subscription: "your plan", metered: "pay per use" }[p.cost] ?? p.cost;
    c.querySelector(".kind").textContent = `${p.type}${p.model ? ` · ${p.model}` : ""}${p.web ? " · web" : ""}`;
    for (const r of p.roles) c.querySelector(".roles").append(el("span", "chip", ROLE[r] ?? r));
    c.querySelector(".bar i").style.width = pct + "%";
    c.querySelector(".use").textContent = `Today: ${lim} · ${fmt(p.today.tokens)} tokens${p.underLimit ? "" : " · limit reached"}`;
    box.append(c);
  }
  const { usage } = await api("GET", "/api/usage?days=7");
  const u = $("#usage"); u.replaceChildren();
  if (!usage.length) u.append(el("p", "dim", "No calls yet."));
  else {
    const tbl = el("table");
    tbl.innerHTML = "<thead><tr><th>Day</th><th>Model</th><th>Calls</th><th>Tokens in</th><th>Tokens out</th></tr></thead><tbody></tbody>";
    for (const r of usage) {
      const tr = el("tr");
      for (const v of [r.day, label(r.provider), r.calls, fmt(r.tokens_in), fmt(r.tokens_out)]) tr.append(el("td", "", String(v)));
      tbl.tBodies[0].append(tr);
    }
    u.append(tbl);
  }
}

async function loadSettings() {
  const s = await rt.settings();
  const sel = $("#theme"); sel.replaceChildren();
  for (const t of await rt.themes()) { const o = el("option", "", t); o.value = t; o.selected = t === s.theme; sel.append(o); }
  sel.onchange = async () => { await rt.setSettings({ theme: sel.value }); await applyTheme(); };
  $("#server-line").textContent = s.server;
}
$("#unpair").onclick = async () => { await rt.unpair(); show("pairing"); };

// ---------- local models: find them, tick the ones you want, add
const JOBS = ["router", "quick", "reason", "code", "write"];
async function loadLocal() {
  const { servers } = await api("GET", "/api/local");
  const box = $("#local-saved"); box.replaceChildren();
  for (const s of servers) {
    const c = el("div", "card provider");
    const row = el("div", "row"); row.append(el("b", "", s.label), el("span", "chip ok", "free"));
    const rm = el("button", "ghost", "Remove"); rm.type = "button";
    rm.onclick = async () => { await api("DELETE", `/api/local/${s.id}`); refresh(); };
    c.append(row, el("div", "dim small", s.models.map((m) => m.model).join(", ")), rm);
    box.append(c);
  }
}
async function findLocal(body, what) {
  $("#lm-state").textContent = what; $("#lm-found").replaceChildren();
  let found;
  try { ({ found } = await api("POST", "/api/local/scan", body)); } catch (e) { $("#lm-state").textContent = e.message; return; }
  $("#lm-state").textContent = found.length ? `Found ${found.length} model server${found.length > 1 ? "s" : ""}. Tick the models you want and pick their jobs.`
    : "No model servers found there. Is Ollama or LM Studio running, and reachable from the server?";
  for (const f of found) {
    const card = el("div", "card found");
    card.append(el("h3", "", `${f.server} · ${f.baseUrl.replace(/^https?:\/\//, "").replace(/\/v1$/, "")}`));
    const list = el("div", "found-list");
    for (const m of f.models) {
      const r = el("div", "found-row");
      const cb = el("input"); cb.type = "checkbox"; cb.checked = m.roles.length > 0;
      const name = el("label", "", ""); name.append(cb, el("b", "", " " + m.model), el("span", "dim small", ` · ${m.size}`));
      const jobs = el("div", "jobs");
      for (const j of JOBS) {
        const b = el("button", "chip" + (m.roles.includes(j) ? " on" : ""), ROLE[j]); b.type = "button"; b.dataset.job = j;
        b.onclick = () => { b.classList.toggle("on"); cb.checked = true; };
        jobs.append(b);
      }
      r.dataset.model = m.model; r.append(name, jobs); list.append(r);
    }
    const add = el("button", "primary", "Add to the table"); add.type = "button";
    add.onclick = async () => {
      const models = [...list.children].filter((r) => r.querySelector("input").checked)
        .map((r) => ({ model: r.dataset.model, roles: [...r.querySelectorAll(".chip.on")].map((b) => b.dataset.job) }));
      try {
        await api("POST", "/api/local", { baseUrl: f.baseUrl, models, key: body.key || undefined });
        card.replaceChildren(el("p", "", `Added ${models.length} model${models.length > 1 ? "s" : ""}. They're at the table now.`)); refresh();
      } catch (e) { add.textContent = e.message; }
    };
    card.append(list, add);
    $("#lm-found").append(card);
  }
}
$("#lm-find").onclick = () => findLocal({}, "Looking on the server for local model apps…");
$("#lm-net").onclick = () => findLocal({ network: true }, "Checking the server's network for model servers. This takes up to a minute…");
$("#lm-addr").addEventListener("submit", (e) => { e.preventDefault(); findLocal({ address: $("#lm-address").value, key: $("#lm-key").value }, "Looking there…"); });

// ---------- accounts: sign in with each company's own page
let signin = null;
async function loadAccounts() {
  const { accounts, kinds } = await api("GET", "/api/accounts");
  const box = $("#accounts"); box.replaceChildren();
  const builtIn = state.providers.filter((p) => !p.account && p.enabled && p.cost !== "local");
  for (const p of builtIn) {
    const c = el("div", "card provider");
    c.append(el("b", "", p.label), el("div", "dim small", p.cost === "local" ? "On your own hardware · free" : "Set up on the server"));
    box.append(c);
  }
  for (const a of accounts) {
    const c = el("div", "card provider");
    const row = el("div", "row"); row.append(el("b", "", a.label), el("span", "chip " + (a.connected ? "ok" : "warn"), a.connected ? "connected" : "signed out"));
    const rm = el("button", "ghost", "Remove"); rm.type = "button";
    rm.onclick = async () => { if (confirm(`Remove ${a.label}? Roundtable will sign out of it.`)) { await api("DELETE", `/api/accounts/${a.id}`); refresh(); } };
    c.append(row, el("div", "dim small", a.kind === "claude" ? "Haiku, Sonnet and Opus seats" : "Codex seat (code and reasoning)"), rm);
    box.append(c);
  }
  const k = $("#kinds"); k.replaceChildren();
  for (const kind of kinds) {
    const b = el("button", "", `Connect ${kind.name}`); b.type = "button";
    b.onclick = () => startSignin(kind);
    k.append(b);
  }
}
async function refresh() {
  const { providers } = await api("GET", "/api/providers"); state.providers = providers;
  fillModels(); loadAccounts(); loadLocal();
}
async function startSignin(kind) {
  const base = kind.id === "claude" ? "My Claude" : "My ChatGPT";
  const taken = new Set(state.providers.map((p) => p.label.split(" · ")[0]));
  let label = base; for (let i = 2; taken.has(label); i++) label = `${base} ${i}`;
  $("#signin").hidden = false; $("#si-title").textContent = `Connecting ${kind.name}…`; $("#si-state").textContent = "Starting the sign-in on the server…";
  $("#si-code").hidden = $("#si-copy").hidden = $("#si-paste").hidden = true;
  try {
    signin = await api("POST", "/api/accounts", { kind: kind.id, label });
  } catch (e) { $("#si-state").textContent = e.message; return; }
  $("#si-how").textContent = signin.how;
  $("#si-open").onclick = () => rt.open(signin.url);
  if (signin.code) { $("#si-code").hidden = $("#si-copy").hidden = false; $("#si-code").textContent = signin.code;
                     $("#si-copy").onclick = () => navigator.clipboard.writeText(signin.code); }
  if (signin.paste) $("#si-paste").hidden = false;
  $("#si-state").textContent = "Waiting for you to finish signing in…";
  poll(signin.id);
}
async function poll(id) {
  while (signin?.id === id) {
    const r = await api("GET", `/api/accounts/${id}/login`);
    if (r.state === "done") { $("#si-state").textContent = "Connected. It's at the table now."; signin = null; setTimeout(() => ($("#signin").hidden = true), 2500); refresh(); return; }
    if (r.state === "failed") { $("#si-state").textContent = "That didn't work: " + (r.error || "sign-in failed") + ". Try again."; signin = null; return; }
    await new Promise((res) => setTimeout(res, 2000));
  }
}
$("#si-paste").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!signin) return;
  try { await api("POST", `/api/accounts/${signin.id}/code`, { code: $("#si-input").value }); $("#si-input").value = ""; $("#si-state").textContent = "Checking the code…"; }
  catch (err) { $("#si-state").textContent = err.message; }
});
$("#si-cancel").onclick = async () => { if (signin) await api("DELETE", `/api/accounts/${signin.id}`).catch(() => {}); signin = null; $("#signin").hidden = true; };

function fillModels() {
  const only = $("#only"); const keep = only.value;
  only.replaceChildren(Object.assign(el("option", "", "Any model"), { value: "" }));
  for (const p of state.providers.filter((p) => p.enabled)) { const o = el("option", "", p.label); o.value = p.id; only.append(o); }
  only.value = keep;
  const seats = $("#seats"); seats.replaceChildren();
  for (const p of state.providers.filter((p) => p.enabled)) {
    const c = el("div", "seat-card"); c.append(el("span", "dot"), el("b", "", p.label), el("span", "dim small", p.roles.map((r) => ROLE[r]).join(" · ")));
    seats.append(c);
  }
}

// ---------- start
async function start() {
  await applyTheme();
  const s = await rt.settings();
  if (!s.paired) { $("#pair-server").value = s.server || ""; show("pairing"); return; }
  try {
    const me = await api("GET", "/api/me");
    state.spaces = me.spaces; state.space = me.spaces[0]?.id ?? "general";
    const { providers } = await api("GET", "/api/providers");
    state.providers = providers;
  } catch (e) {
    if (String(e.message).includes("not paired")) return;
    show("main"); $("#hello").textContent = "Can't reach the server"; return;
  }
  show("main");
  fillModels();
  renderSpaces();
  newThread();
}
start();
