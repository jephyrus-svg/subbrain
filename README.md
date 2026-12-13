# Subbrain

**A local-first work memory for your AI chats.** Subbrain pulls in your ChatGPT, Claude, Gemini and Grok conversations (plus Claude Code / Codex sessions), figures out which ones are **done, in progress or stalled**, groups them into **projects and tasks with a next step**, and lets any AI agent pick up where you left off through a **layered MCP table of contents** — reading only as much as it needs.

> **Status: v0.2.0-alpha.1.** It works end to end on real data, but expect rough edges (see [Known limitations](#known-limitations)). Everything runs on your machine; nothing is uploaded except the (optional) LLM classification calls you configure.

## What's new in v0.2.0-alpha.1: agent inbox

Your AI agents can now file their own conversations into Subbrain. Point Subbrain at a folder that your agents write to (a local folder, or one synced by Google Drive for desktop, Dropbox, iCloud Drive or Syncthing). Each agent saves one conversation per `subbrain-agent/1` JSONL file, and Subbrain picks up new and continued conversations at start-up and every 60 seconds, without duplicates. It only reads the files (never moves, edits or deletes them), skips and retries files it cannot read yet, and does not send them to an LLM, so importing costs nothing. Imported conversations show up with the source **Agent**. Details, file format and a copy-paste upload rule for your agents (English and Korean): [docs/agent-inbox.md](docs/agent-inbox.md). Full list of changes: [CHANGELOG.md](CHANGELOG.md).

![Graph home: projects as clusters, the selected project's next step and "Continue in ChatGPT"](docs/screenshots/01-home-graph.png)

<sub>Demo data: a fictional indie developer launching a SaaS, writing a novel, learning Rust and planning a trip — across ChatGPT, Claude, Gemini, Grok and Claude Code.</sub>

## Why another "AI memory" tool?

Most tools either archive chats (search them later) or give an agent a memory store. Subbrain sits in between: it treats your chats as **work** and tells you what state that work is in.

| | Subbrain | [kept](https://github.com/egroup-labs/kept) | [basic-memory](https://github.com/basicmachines-co/basic-memory) | [mem0](https://github.com/mem0ai/mem0) |
|---|---|---|---|---|
| Import ChatGPT / Claude / Gemini / Grok chats | ✅ | ✅ | — | — |
| **Status per chat: done / in progress / stalled / moved elsewhere** | ✅ | — | — | — |
| **Projects → tasks with an AI-suggested next step** | ✅ | — | — | — |
| **Weekly review** (done, started, stalled, long-idle) — rule-based, no LLM cost | ✅ | — | — | — |
| **Archive-only cleanup** of finished chats in the source services (never deletes) | ✅ | — | — | — |
| **Layered TOC over MCP** (index → project → task → excerpt) to keep agent context small | ✅ | flat MCP search | — | — |
| **Shared, editable Markdown memory with git history & revert** | ✅ | — | ✅ | — |
| **Agent inbox**: agents drop their own conversations into a watched folder, imported automatically | ✅ | — | — | — |
| Local-first, SQLite single source of truth, Obsidian vault export | ✅ | ✅ | ✅ | — |

### What's unique

- **Status classification of chats.** Each conversation gets a status (*done · in progress · stalled · quick question*) and an outcome (*done · moved to another tool · interrupted · open*). "Let's continue tomorrow" is not done; "summarize this, I'll continue in Claude Code" is a hand-off, not an abandoned chat.
- **Project / task grouping with next steps.** Conversations about the same goal are merged into a task; tasks roll up into projects; each task carries a one-line next step (AI-suggested or written by you — your edits are never overwritten).
- **Weekly review.** What you finished, started, left stalled and forgot about — computed with rules, zero LLM calls.
- **Archive-only cleanup.** Finished chats are exported once more and queued for archiving in the source service. Subbrain never deletes and never drives your browser; for ChatGPT you click Archive yourself, for services without archive it is only marked as tidied inside Subbrain.
- **Layered TOC for agents (MCP).** `toc_index` → `toc_project` → `toc_task` → `toc_conversation_excerpt`. An agent reads the 2 KB index first and only drills into what matters, instead of loading your whole history. Sensitive projects (🔒) are excluded and person names are masked.
- **Shared editable memory.** `tools/memory/` mirrors the TOC into a plain Markdown folder under local git. Any bot can read it, append to its own "my notes" block, and every change can be reverted (`memory-revert.sh`). Notes and next-step edits sync back to Subbrain.
- **Agent inbox.** Besides the chats you export yourself, every agent you use can save its own conversations to a shared folder, and Subbrain imports them on its own. See [Agent inbox](#agent-inbox-all-your-agents-conversations).


## Install for everyone (Download)

You do **not** need to install Node or git. Grab the pre-release for your computer from **[Releases](https://github.com/jephyrus-svg/subbrain/releases)** (look for `v0.1.0-alpha.1` or later). No API key is required — the built-in rule classifier works offline. The first launch creates `~/.subbrain` (on Windows, `%USERPROFILE%\.subbrain`) and opens the app at [http://127.0.0.1:4545](http://127.0.0.1:4545). To use a different port: set the `SUBBRAIN_PORT` environment variable (or see the README inside the zip). Health check: [http://127.0.0.1:4545/api/v1/health](http://127.0.0.1:4545/api/v1/health) should return `{"status":"ok",…}`.

| Computer | File to download |
|---|---|
| macOS (Apple Silicon, M1–M4) | `subbrain-*-darwin-arm64.zip` |
| macOS (Intel) | `subbrain-*-darwin-x64.zip` |
| Windows 10/11 (64-bit) | `subbrain-*-win32-x64.zip` |
| Linux (x64) | `subbrain-*-linux-x64.tar.gz` |
| Chrome extension (optional) | `subbrain-extension-*.zip` |

### macOS

1. Open the zip. In the `subbrain` folder, double-click **`Subbrain 시작.command`**.
2. If macOS says the file “can't be opened because it is from an unidentified developer”: **right-click** the file → **Open** → **Open**. Or go to **System Settings → Privacy & Security**, scroll down, and click **Open Anyway**.
3. A Terminal window stays open while Subbrain is running; the browser should open on its own. To quit, close that Terminal window or double-click **`Subbrain 종료.command`**.

The app is **unsigned**. That warning is expected until we ship a signed build. The Windows and macOS packages have not yet been tested on a real Mac/PC in this release (they were packaged on Linux with official Node runtimes).

### Windows

1. Open the zip and copy the `subbrain` folder somewhere like `Documents`.
2. Double-click **`Subbrain 시작.bat`**.
3. If SmartScreen says “Windows protected your PC”: click **More info** (추가 정보) → **Run anyway** (실행).
4. To quit, close the window or double-click **`종료.bat`**.

### Linux

```bash
tar -xzf subbrain-*-linux-x64.tar.gz
cd subbrain
./start.sh
```

To quit: close the terminal or run `./stop.sh`.

### Chrome extension (optional)

Captures the chat you are looking at on chatgpt.com / claude.ai and sends it to the local engine (screen reading only).

1. Download `subbrain-extension-*.zip` from the same Release, then unzip it.
2. Open [chrome://extensions](chrome://extensions), turn on **Developer mode**.
3. Click **Load unpacked** (압축해제된 확장 프로그램 로드) and select the unzipped folder (the one that contains `manifest.json`).
4. Start Subbrain first, then pair the extension from its popup.

Building from source instead: `pnpm --filter @subbrain/extension build`, then load the `extension/dist` folder the same way.

## Quick start

Requires **Node 22.16+** (uses the built-in `node:sqlite` with FTS5; 22.13–22.15 lack FTS5) and git. Tested on Node 22.23 and 24.22. pnpm is used via corepack.

```bash
git clone https://github.com/jephyrus-svg/subbrain.git
cd subbrain
npm run setup      # installs deps, builds the web app, creates fake demo data, optionally asks for a Gemini key
npm run demo       # → http://127.0.0.1:4545  (fictional sample data, no key, no network)
npm run demo -- --lang ko   # the Korean demo dataset and Korean texts
```

> Use `npm run setup` (or `pnpm run setup`) — plain `pnpm setup` is a built-in pnpm command.

When you're ready for your own data:

```bash
npm run import -- ~/Downloads/chatgpt-export.zip     # ChatGPT: Settings → Data controls → Export data
npm run import -- ~/Downloads/claude-export.zip      # Claude: Settings → Privacy → Export data
npm run import -- ~/Downloads/takeout.zip            # Gemini: takeout.google.com → My Activity → Gemini Apps
npm run app                                          # → http://127.0.0.1:4545, data in ~/.subbrain
```

- After start, the UI is at http://127.0.0.1:4545 (change the port with `SUBBRAIN_PORT`). A healthy engine answers `{"status":"ok",…}` at **http://127.0.0.1:4545/api/v1/health**.
- Your data lives in `~/.subbrain`. The Obsidian vault defaults to `~/.subbrain/vault`. If a `~/SubBrain` folder already exists (earlier versions), that path is kept. Override with `SUBBRAIN_HOME` / `SUBBRAIN_VAULT`.
- **No API key?** Everything works with the built-in rule classifier (free, offline). Add `--no-classify` to import without classifying at all.
- **Gemini key** (optional, recommended): entered during `npm run setup` or in Settings. Stored only in `~/.subbrain/secrets.json` (mode 600). Other providers: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, or a local Ollama model. A daily cost cap (`llm.dailyCostCapUsd`, default $10) defers anything beyond it.
- Secrets in chats (API keys, emails, phone numbers, card numbers…) are masked before anything is sent to an LLM; sensitive projects and keywords are never sent.

### Language

- English by default. `--lang ko` (or `SUBBRAIN_LANG=ko`) switches the demo dataset, server-generated text (morning digest, next-step reasons, stalled labels, rule-classifier summaries, TOC/MCP text, terminal messages) and the classification prompt to Korean: `npm run demo -- --lang ko`, `npm run app -- --lang ko`.
- UI only: add `?lang=ko` to the URL or use the 한국어 / EN button in the top bar. (The UI and server languages are set separately, so mixing them gives mixed text.)
- The English demo re-seeds on every `npm run demo` so its dates stay relative to today; add `--keep` to reuse the existing `.demo/` data.

### Connect an AI agent (MCP)

```bash
cd packages/core && npx tsx src/cli.ts mcp            # STDIO MCP server, read-only by default
```

The MCP server talks to the core at `http://127.0.0.1:$SUBBRAIN_PORT` (default 4545). If you changed the port, set `SUBBRAIN_PORT` or pass `--core http://127.0.0.1:<port>`.

See [docs/mcp-guide.md](docs/mcp-guide.md) and [docs/toc-guide.md](docs/toc-guide.md) (Korean for now). Write tools (`toc_update_task`, undo) are only registered with `--write`, and every write can be reverted from the "Written by AI" list.

### Shared memory folder

```bash
node scripts/toc-export.mjs --out /tmp/snap                 # snapshot the TOC from a running core
MEMORY_DIR=~/subbrain-memory bash tools/memory/memory-regen.sh /tmp/snap/toc-latest.tgz
bash tools/memory/memory-log.sh                              # history
bash tools/memory/memory-revert.sh <commit>                  # undo a change (as a new commit)
```

### Agent inbox (all your agents' conversations)

Let every agent you use (chat bots, Claude Code routines, cloud agents, scripts) save its own conversations once a day as
`subbrain-agent/1` JSONL files into an **agent inbox folder** — one sub-folder per agent. Subbrain watches the inbox
(default `~/.subbrain/inbox/agents`, add more with `agent-inbox add-root`) and imports new and continued conversations
without duplicates, never deleting the files and without LLM cost. The transport is yours: Google Drive for desktop,
Dropbox, iCloud Drive, Syncthing or a folder a local agent writes to. Format, configuration and a copy-paste upload rule for
your agents (English and Korean): [docs/agent-inbox.md](docs/agent-inbox.md).

```bash
npx tsx packages/core/src/cli.ts agent-inbox add-root "~/Dropbox/agents"
npx tsx packages/core/src/cli.ts agent-inbox scan     # or just keep the app running: it checks every 60 s
```

The demo includes three fictional agents (Scout, Forge, Quill) imported through the same inbox.

## How it works

```
packages/shared   API types, zod schemas, constants, mock JSON (generated from the engine)
packages/core     local engine: Hono HTTP API on 127.0.0.1, SQLite (node:sqlite, FTS5), importers,
                  classifier (LLM via AI SDK or rules), rule engine, Obsidian vault writer, digest,
                  weekly review, cleanup, ontology, MCP server, layered TOC
web               React + Vite UI (Graphite dark design, Pretendard). Mock mode runs without a core.
extension         Chrome MV3 extension that captures chats from chatgpt.com / claude.ai (optional)
scripts           setup / run / import helpers, TOC export, memory write-back, API contract generator
tools/memory      shared Markdown memory folder (local git, revertable)
```

- SQLite is the single source of truth; the Obsidian vault is written one way (your edits there are backed up, not lost).
- The API contract is in [API_CONTRACT.md](API_CONTRACT.md) (generated; Korean).
- Developer notes: [docs/dev-guide_ko.md](docs/dev-guide_ko.md) (Korean).

## Development

```bash
pnpm install
pnpm test          # core tests (vitest)
pnpm --filter @subbrain/extension test
pnpm typecheck     # shared · core · web · extension
pnpm --filter @subbrain/web dev        # UI in mock mode, no core needed (http://127.0.0.1:5173)
pnpm dev                               # core in watch mode on the dev data folder (.data/)
```

## Known limitations

- **Alpha.** APIs and the database schema may still change between versions (migrations are automatic, back up `~/.subbrain` anyway).
- **Some Korean internals remain.** UI, demo data, digest, next steps, TOC/MCP text and CLI messages are English by default. Still Korean-only: the generated Obsidian vault notes, most non-TOC MCP tool descriptions, the ontology extraction prompt, rarely-seen API error messages, docs under `docs/`, the API contract, code comments, and the stored status values (`진행 중`, `멈춤` …) that the UI translates for display. The rule classifier still detects "continue later" phrases best in Korean.
- Times and day boundaries use your system time zone (fixed at startup; override with `SUBBRAIN_UTC_OFFSET=+02:00`). Restart the core after a DST change.
- The rule classifier (no key) is much less accurate than an LLM.
- Chat cleanup only marks / queues archiving; the deletion executor is intentionally off.
- The Chrome extension depends on the ChatGPT / Claude page structure and may break when they change.
- Installer zips for macOS and Windows are unsigned and were packaged on Linux; they have not yet been tested on a real Mac or Windows PC. Linux x64 was verified. The developer flow is tested on macOS and Linux.
- Timeline and time-rewind views are placeholders.

## Roadmap

- Configurable time zone; English vault notes and MCP tool descriptions
- Packaged desktop app / single binary, auto-start
- Automatic skill extraction from finished tasks (opt-in, with cost estimate first)
- Post-task tidy step that updates the memory folder automatically
- More importers (Perplexity, Copilot, Cursor chats)

## Screenshots

| | |
|---|---|
| ![Graph home](docs/screenshots/01-home-graph.png) | ![Tasks by status](docs/screenshots/02-tasks.png) |
| ![Task detail](docs/screenshots/03-task-detail.png) | ![Weekly review](docs/screenshots/04-weekly-review.png) |
| ![Today's digest](docs/screenshots/05-todays-digest.png) | |

All from `npm run demo` (fictional data, 1280×800). Shot list for the rest (cleanup, MCP, memory folder, demo video): [docs/SCREENSHOTS.md](docs/SCREENSHOTS.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Bug reports with an anonymized export sample are the most helpful thing right now.

## License

[MIT](LICENSE) © headam
