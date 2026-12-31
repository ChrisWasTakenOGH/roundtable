<div align="center">

<img src="app/ui/icon.png" width="96" alt="">

# Roundtable

**All your AIs at one table.** Ask one question. Roundtable splits it into parts, hands each part to the model that suits it
best (your local models, your Claude or ChatGPT plan, any API key) and joins the work into one answer, with sources.

Self-hosted. Your server holds every model and login. The apps only hold a pairing token.

<img src="docs/img/answer.png" alt="Roundtable answering a two-part question: a research seat and a code seat worked in parallel" width="860">

</div>

## Why

You probably pay for more than one AI, and you may run a model at home too. Each is good at different things, and each has
limits. Roundtable puts them all behind one prompt box and spends them wisely:

- **The cheapest model that can do the job does it.** A small local model routes your prompt in about a second. Simple
  parts stay local and free. Only the hard parts reach your paid plans.
- **Parts run in parallel.** "Find the current price of X and write code that uses it" becomes a research seat and a code
  seat working at the same time, then one joined answer.
- **Web answers come with links.** Research goes to a model that can search the web, and every fact keeps its source.
- **Budgets per model.** Set calls or tokens per day for each plan or key. When one runs low, work moves to the next model.
- **Spaces.** Keep Home, Work, Side project and so on apart, each with a short note the models see.
- **You can watch the table.** Every seat shows who is working, what they wrote, the tokens used and the time taken.

## What it connects to

| Kind | Examples | Type in `server.json` |
|---|---|---|
| Local models | Ollama, LM Studio, llama.cpp server, vLLM, MLX servers, any OpenAI-compatible gateway | `openai` |
| API keys | OpenAI, OpenRouter, Groq, Mistral, Together, DeepSeek, Gemini (OpenAI endpoint) | `openai` |
| Anthropic API | Claude models on your API key | `anthropic` |
| Your Claude plan | [Claude Code](https://claude.com/claude-code) CLI, logged in on the server | `claude-code` |
| Your ChatGPT plan | [Codex](https://github.com/openai/codex) CLI, logged in on the server | `codex` |
| Gemini | [Gemini CLI](https://github.com/google-gemini/gemini-cli), logged in on the server | `gemini-cli` |

**Connect accounts from the app.** Open *Accounts* and press *Connect Claude* or *Connect ChatGPT*. Roundtable starts the
company's own sign-in on your server (Claude Code's `claude auth login`, Codex's device-code login) and shows you the link
and code. You sign in on their real page, and the account joins the table with its own seats. Each account keeps its login in
its own folder, so you can connect more than one. No API keys and no extra billing: it uses the plan you already pay for.

Subscription CLIs run with no file, shell or MCP tools. Only web search and fetch are allowed, and only for research. Use
your subscriptions for your own questions, as their terms allow. Don't use them to serve other people.

> **Status: 0.1, early.** In daily use with Claude Code. The OpenAI-compatible adapter (Ollama, LM Studio, gateways) is
> covered by tests, streaming and non-streaming. The `codex`, `gemini-cli` and `anthropic` adapters follow their documented
> formats but haven't been run against the real services yet. Reports are welcome.

## How it works

```
 you ──► app (desktop / phone) ──► Roundtable server ──► router (small, fast model)
                                         │                   │  plan: 1–4 tasks, each with a role
                                         │        ┌──────────┼───────────┬────────────┐
                                         │      quick      reason       code       research
                                         │   (local, free) (your plan) (Codex)   (web + links)
                                         │        └──────────┴─────┬─────┴────────────┘
                                         └──────────── writer joins the parts ◄┘
```

Each role has an ordered list of models. The server uses the first one that is on, healthy and under its daily limit. If a
model fails, the task moves to the next one. **Auto** mode keeps your order. **Thrifty** prefers local models, and **Deep**
prefers the strongest ones. You can also send a prompt straight to one model.

## Install

**1. Get the app** from [Releases](https://github.com/ChrisWasTakenOGH/roundtable/releases/latest):

| System | Download | Notes |
|---|---|---|
| Linux | `.AppImage` (any distro) or `.deb` (Debian, Ubuntu) | AppImage: `chmod +x` it and run |
| Windows 10/11 | `.exe` installer | Not signed yet: on the blue SmartScreen box press *More info → Run anyway* |
| macOS 12+ | `.dmg` (Apple silicon or Intel) | Not signed yet: right-click the app, *Open*, then *Open* again |

**2. Open it and choose:**

- **Use this computer**: Roundtable runs its server inside the app. Best if you have one computer. Done.
- **Connect to a server**: for an always-on box (homelab, NAS, spare PC) that your desktop and phone share. See below.

**3. Add your AIs** in *Connections*: *Find local models* (Ollama, LM Studio and others), *Connect Claude*, *Connect ChatGPT*.

### Run a server on its own machine (optional)

Any Linux, macOS or Windows machine with [Node.js](https://nodejs.org) 22.18 or newer:

```bash
git clone https://github.com/ChrisWasTakenOGH/roundtable && cd roundtable/server
./install.sh                    # Linux (systemd) or macOS (launchd): starts now and at boot
node src/main.ts pair           # one-time code for the app
```

On Windows: `powershell -ExecutionPolicy Bypass -File install.ps1`, then `node src\main.ts pair`.

It needs no config file. Add models and accounts from the app. For the subscription CLIs, install them on the server:
`npm i -g @anthropic-ai/claude-code @openai/codex`. For advanced setups (fixed role order, limits, private CAs, TLS), copy
`server/examples/server.json` to `~/.config/roundtable/server.json`.

## Themes

The app follows your desktop. On Linux rices that write `~/.cache/rice/theme.json`, it uses your colors automatically.
It also ships **Night**, **Paper**, **Halftone** (black cards, bone ink, printed dots) and **Codex** (notebook parchment).
A theme is a small JSON file in `app/themes/`: colors, three fonts and a corner radius.

## Security

- Keys and logins stay on the server. Name a key file (mode 600) or an environment variable in `server.json`. Never paste
  a key into the config itself.
- Apps pair with a one-time code (10 minutes, 5 tries a minute) and get a long random token. The server stores only its
  SHA-256 hash. `roundtable-server devices` lists paired devices, and `revoke <id>` removes one.
- Serve on your LAN or over a VPN (WireGuard, Tailscale). For anything beyond your LAN, set `listen.tls`. Don't port-forward
  it to the internet.
- Private CAs work: set `caFile` on a provider instead of turning off certificate checks.

## Roadmap

- Phone app (Android first), from the same UI
- Shared memory per space (short summaries, so big models get context without long histories)
- Model health dashboard and "who's free" view
- Answer cache for repeat questions
- File and image input

## Contributing

Issues and pull requests are welcome, especially adapters for more providers and real-world reports on the CLI adapters.
Run the server tests with `cd server && npm test`.

## License

MIT
