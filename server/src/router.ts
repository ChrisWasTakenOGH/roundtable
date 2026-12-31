// The table: read a prompt, split it into tasks, give each task to the cheapest model that suits it, then join the work.
import path from "node:path";
import type { Config, ProviderConf, Role } from "./config.ts";
import { run, type Result } from "./providers.ts";
import type { Store } from "./store.ts";
import { Accounts } from "./accounts.ts";
import { Local } from "./local.ts";

export interface Task { id: string; role: Exclude<Role, "router" | "write">; prompt: string; }
export interface Plan { tasks: Task[]; join: boolean; why: string; by: string; }
export type Event =
  | { type: "thread"; id: string }
  | { type: "plan"; plan: Plan }
  | { type: "task.start"; id: string; role: string; provider: string; label: string }
  | { type: "task.delta"; id: string; text: string }
  | { type: "task.done"; id: string; provider: string; text: string; tokensIn: number; tokensOut: number; ms: number }
  | { type: "task.retry"; id: string; provider: string; error: string }
  | { type: "task.error"; id: string; error: string }
  | { type: "answer.start"; provider: string; label: string }
  | { type: "answer.delta"; text: string }
  | { type: "answer.done"; text: string; provider: string; tokensIn: number; tokensOut: number }
  | { type: "done"; ms: number }
  | { type: "error"; error: string };

export interface Ask { prompt: string; space: string; history: { role: string; text: string }[]; mode: "auto" | "fast" | "deep";
  only?: string; }

const WORKER_ROLES = ["quick", "reason", "code", "research"] as const;

const ROUTER_SYSTEM = `You are the router of a team of AI models. Read the user's request and plan who does what.
Roles (prefer the cheapest role that can do the job well):
- quick: the DEFAULT. Brainstorming, naming, ideas, drafts, emails, summaries, rewording, explanations, how-tos, general
  questions and everyday advice. Cheapest.
- reason: ONLY for genuinely hard work: multi-step logic or math, careful plans with real trade-offs, deep expert analysis,
  long important documents. If in doubt, choose quick.
- code: writing, fixing or explaining code and commands.
- research: anything needing current or outside facts from the web (news, prices, products, people, "latest", sources).
Rules: use as FEW tasks as possible. One task is normal. Split only when parts are truly independent (for example research a
topic AND write code). At most {max} tasks. Each task prompt must stand alone and contain every detail it needs.
Reply with JSON only: {"tasks":[{"role":"quick|reason|code|research","prompt":"..."}],"why":"<one short sentence>"}`;

const WORKER_SYSTEM = (role: string, space: string, notes?: string) =>
  `You are one member of a team of AI models answering for the user. Your part: ${role}. Space: ${space}.` +
  (notes ? `\nAbout this space: ${notes}` : "") +
  `\nBe direct and specific. Use Markdown. ${role === "research"
    ? "Search the web, prefer primary sources, and cite each fact with its URL as a Markdown link."
    : "If you are unsure of a fact, say so instead of guessing."}`;

const JOIN_SYSTEM = `You write the final answer for the user from the work of several AI models.
Merge their results into one clear answer in Markdown. Keep every source link they give. Do not mention the models,
tasks or this process. If results disagree, say so briefly. Lead with the answer.`;

/** Keyword fallback when no router model answers. */
export function guessRole(prompt: string): Task["role"] {
  const t = prompt.toLowerCase();
  if (/```|\b(code|function|script|bug|error|regex|sql|python|javascript|typescript|bash|compile|stack trace|api)\b/.test(t)) return "code";
  if (/\b(latest|today|news|current|price|prices|cost of|who is|release|202\d|recent|search|sources?|compare|best .* for)\b/.test(t)) return "research";
  if (t.length > 400 || /\b(plan|strategy|analy[sz]e|why|prove|design|pros and cons|trade-?offs?)\b/.test(t)) return "reason";
  return "quick";
}

export class Table {
  cfg: Config;
  store: Store;
  accounts: Accounts;
  local: Local;
  constructor(cfg: Config, store: Store) { this.cfg = cfg; this.store = store; this.accounts = new Accounts(cfg.dataDir); this.local = new Local(cfg.dataDir); }

  /** Configured providers, then those from accounts connected in the app. */
  all(): { providers: ProviderConf[]; roles: Partial<Record<Role, string[]>> } {
    const extra = this.accounts.providers(), loc = this.local.providers(), roles: Partial<Record<Role, string[]>> = {};
    for (const r of new Set([...Object.keys(this.cfg.roles), ...Object.keys(extra.roles), ...Object.keys(loc.roles)]) as Set<Role>) {
      // free local models added in the app go first for routing and quick work; elsewhere your configured order wins
      const mine = loc.roles[r] ?? [], front = r === "router" || r === "quick";
      roles[r] = [...(front ? mine : []), ...(this.cfg.roles[r] ?? []), ...(front ? [] : mine), ...(extra.roles[r] ?? [])];
    }
    return { providers: [...this.cfg.providers, ...loc.providers, ...extra.providers], roles };
  }

  provider(id: string) { return this.all().providers.find((p) => p.id === id); }

  /** Providers for a role in the configured order, skipping disabled ones and those over today's limits. */
  candidates(role: Role, mode: Ask["mode"] = "auto"): ProviderConf[] {
    const { providers, roles } = this.all();
    let list = (roles[role] ?? []).map((id) => providers.find((p) => p.id === id)!).filter((p) => p && p.enabled !== false && this.underLimit(p));
    if (role === "research") list = list.filter((p) => p.web);
    if (mode === "fast") list = [...list].sort((a, b) => rank(a) - rank(b));
    if (mode === "deep") list = [...list].sort((a, b) => rank(b) - rank(a));
    return list;
  }

  underLimit(p: ProviderConf) {
    const u = this.store.usedToday(p.id), l = p.limits ?? {};
    return (l.callsPerDay === undefined || u.calls < l.callsPerDay) && (l.tokensPerDay === undefined || u.tokens < l.tokensPerDay);
  }

  async plan(a: Ask, signal?: AbortSignal): Promise<Plan> {
    if (a.only) return { tasks: [{ id: "t1", role: guessRole(a.prompt), prompt: a.prompt }], join: false, why: "you picked the model", by: "you" };
    const ctx = a.history.slice(-4).map((m) => `${m.role}: ${m.text.slice(0, 600)}`).join("\n");
    const prompt = (ctx ? `Earlier in this conversation:\n${ctx}\n\n` : "") + `Request:\n${a.prompt}`;
    for (const p of this.candidates("router")) {
      try {
        const r = await this.call(p, { system: ROUTER_SYSTEM.replace("{max}", String(this.cfg.maxTasks)), prompt, maxTokens: 700, signal });
        const o = parseJson(r.text);
        const tasks: Task[] = (o?.tasks ?? []).slice(0, this.cfg.maxTasks)
          .filter((t: any) => WORKER_ROLES.includes(t.role) && typeof t.prompt === "string" && t.prompt.trim())
          .map((t: any, i: number) => ({ id: `t${i + 1}`, role: t.role, prompt: t.prompt.trim() }));
        if (tasks.length) {
          if (tasks.length === 1) tasks[0].prompt = withContext(a, tasks[0].prompt);
          return { tasks, join: tasks.length > 1, why: String(o.why ?? "").slice(0, 200), by: p.id };
        }
      } catch { /* next router, then the keyword guess */ }
    }
    return { tasks: [{ id: "t1", role: guessRole(a.prompt), prompt: withContext(a, a.prompt) }], join: false,
             why: "no router model answered: picked by keywords", by: "keywords" };
  }

  async call(p: ProviderConf, c: Omit<Parameters<typeof run>[1], "workDir">): Promise<Result> {
    const r = await run(p, { ...c, workDir: path.join(this.cfg.dataDir, "work") });
    this.store.record(p.id, r.tokensIn, r.tokensOut);
    return r;
  }

  async ask(a: Ask, emit: (e: Event) => void, signal?: AbortSignal): Promise<{ text: string; meta: any }> {
    const t0 = Date.now();
    const plan = await this.plan(a, signal);
    emit({ type: "plan", plan });
    const space = this.cfg.spaces.find((s) => s.id === a.space);
    const results = await Promise.all(plan.tasks.map((t) => this.work(t, a, space?.label ?? a.space, space?.notes, emit, signal)));
    let text: string, by: string, tin = 0, tout = 0;
    const ok = results.filter((r) => r.text);
    if (!ok.length) throw new Error("no model could do this right now: " + results.map((r) => r.error).filter(Boolean).join("; "));
    if (!plan.join || ok.length === 1) {
      ({ text, provider: by } = ok[0] as any);
      emit({ type: "answer.done", text, provider: by, tokensIn: 0, tokensOut: 0 });
    } else {
      const work = plan.tasks.map((t, i) => `## Part ${i + 1} (${t.role})\nTask: ${t.prompt}\n\nResult:\n${results[i].text || "(failed)"}`).join("\n\n");
      const joined = await this.withFallback("write", a.mode, async (p) => {
        emit({ type: "answer.start", provider: p.id, label: p.label ?? p.id });
        return this.call(p, { system: JOIN_SYSTEM, prompt: `User's request:\n${a.prompt}\n\nWork from the team:\n${work}`, maxTokens: 3000,
                              onDelta: (d) => emit({ type: "answer.delta", text: d }), signal });
      });
      if (joined) { text = joined.r.text; by = joined.p.id; tin = joined.r.tokensIn; tout = joined.r.tokensOut; }
      else { text = ok.map((r) => r.text).join("\n\n---\n\n"); by = "joined as-is"; }
      emit({ type: "answer.done", text, provider: by, tokensIn: tin, tokensOut: tout });
    }
    emit({ type: "done", ms: Date.now() - t0 });
    return { text, meta: { plan, by, tasks: results.map((r) => ({ ...r, text: r.text.slice(0, 20_000) })), ms: Date.now() - t0 } };
  }

  private async withFallback(role: Role, mode: Ask["mode"], f: (p: ProviderConf) => Promise<Result>, only?: string,
                             onRetry?: (p: ProviderConf, e: Error) => void) {
    const list = only ? [this.provider(only)].filter((p): p is ProviderConf => !!p) : this.candidates(role, mode);
    for (const p of list) {
      try { return { p, r: await f(p) }; } catch (e) { onRetry?.(p, e as Error); }
    }
    return null;
  }

  private async work(t: Task, a: Ask, space: string, notes: string | undefined, emit: (e: Event) => void, signal?: AbortSignal) {
    const started = Date.now();
    let lastError = "";
    const got = await this.withFallback(t.role, a.mode, (p) => {
      emit({ type: "task.start", id: t.id, role: t.role, provider: p.id, label: p.label ?? p.id });
      return this.call(p, { system: WORKER_SYSTEM(t.role, space, notes), prompt: t.prompt, web: t.role === "research", maxTokens: 4000,
                            onDelta: (d) => emit({ type: "task.delta", id: t.id, text: d }), signal });
    }, a.only, (p, e) => { lastError = `${p.id}: ${e.message}`; emit({ type: "task.retry", id: t.id, provider: p.id, error: e.message.slice(0, 300) }); });
    if (!got) {
      const error = lastError || `no model is set up for "${t.role}"`;
      emit({ type: "task.error", id: t.id, error });
      return { id: t.id, role: t.role, provider: "", text: "", error, ms: Date.now() - started, tokensIn: 0, tokensOut: 0 };
    }
    emit({ type: "task.done", id: t.id, provider: got.p.id, text: got.r.text, tokensIn: got.r.tokensIn, tokensOut: got.r.tokensOut, ms: Date.now() - started });
    return { id: t.id, role: t.role, provider: got.p.id, text: got.r.text, error: "", ms: Date.now() - started,
             tokensIn: got.r.tokensIn, tokensOut: got.r.tokensOut };
  }
}

const rank = (p: ProviderConf) => ({ local: 0, subscription: 1, metered: 2 }[p.cost ?? "subscription"]);

function withContext(a: Ask, prompt: string) {
  if (!a.history.length) return prompt;
  const ctx = a.history.slice(-6).map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.text.slice(0, 1500)}`).join("\n\n");
  return `Conversation so far:\n${ctx}\n\nNow: ${prompt}`;
}

export function parseJson(s: string): any {
  const m = s.replace(/```(?:json)?/g, "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}
