# Agent inbox — let every agent file its own conversations

> 한국어 설명은 아래에 있어요 → [한국어](#한국어)

Subbrain can keep the conversations of **all your agents** — chat bots, Claude Code routines, Gemini gems,
cloud agents, scripts — not just the chats you export yourself. The model is simple:

1. **Each agent collects its own conversations once a day** and writes them as `subbrain-agent/1` JSONL files.
2. The files land in an **agent inbox folder**, one sub-folder per agent.
3. **Subbrain (one place, your computer) watches the inbox** and imports new and updated conversations.

How the files travel is up to you. Subbrain only reads folders; it does not depend on any relay server, meeting
room or cloud API. Anything that ends up as files on disk works:

| Transport | Inbox folder to configure (example) |
|---|---|
| A local agent (Claude Code, a cron script) writes directly | `~/.subbrain/inbox/agents` (the default) |
| Google Drive for desktop | `~/Library/CloudStorage/GoogleDrive-*/My Drive/agents` |
| Dropbox | `~/Dropbox/agents` or `~/Library/CloudStorage/Dropbox/agents` |
| iCloud Drive | `~/Library/Mobile Documents/com~apple~CloudDocs/agents` |
| Syncthing / a NAS share | any synced folder |

## Configure

The default inbox is `<data folder>/inbox/agents` (for the desktop app: `~/.subbrain/inbox/agents`).
Add more folders with the CLI, the API or an environment variable:

```bash
# list status, roots and per-agent counts
npx tsx packages/core/src/cli.ts agent-inbox status
# replace the list of roots ('*' works inside one path segment, '{home}' = Subbrain data folder)
npx tsx packages/core/src/cli.ts agent-inbox roots "{home}/inbox/agents" "~/Dropbox/agents"
# add one root / scan now / turn watching off or on
npx tsx packages/core/src/cli.ts agent-inbox add-root "~/Library/CloudStorage/GoogleDrive-*/My Drive/agents"
npx tsx packages/core/src/cli.ts agent-inbox scan
npx tsx packages/core/src/cli.ts agent-inbox off
```

HTTP (engine running): `GET /api/v1/agent-inbox`, `POST /api/v1/agent-inbox/scan`,
`PUT /api/v1/agent-inbox/config` with `{ "roots": [...], "enabled": true, "pollIntervalSec": 60 }`.
Environment: `SUBBRAIN_AGENT_INBOX="dir1,dir2"` (used until roots are saved via CLI/API).

What the engine does:

- Scans the roots on start-up and every 60 s (polling — cloud-sync folders do not reliably send file events).
- Tracks every file (size, mtime, SHA-256), so restarts only re-read changed files.
- One conversation per `(source, id)`. If the same id arrives again with more messages — even in a file with a
  new date — the newest version (`updated`, then message count) is upserted. **No duplicates.**
- **Never deletes, moves or edits inbox files.** Broken files are listed under `errors` and skipped.
- Folders named `결과물`, `deliverables`, `outputs`, `artifacts`, `attachments` are not scanned (keep agent output files there).
- Imported conversations appear with the source **Agent** and the title prefix `[agent or bot name]`. They are **not sent
  to an LLM** automatically (zero cost); classify them later from the web UI if you want.
- Legacy Markdown summaries with YAML front matter (`id`, `title`, `source`/`source_ai`) are accepted as
  low-fidelity "summary only" conversations. Plain notes without front matter are ignored.

## File format: `subbrain-agent/1`

One conversation per file, UTF-8, one JSON object per line.

```jsonl
{"type":"meta","schema":"subbrain-agent/1","source":"scout","bot":"Scout · research","id":"scout__20261201-01","title":"Competitor pricing scan","status":"완료","summary":"Compared five tools; suggested a two-tier price.","next_step":"Draft the pricing table","project":"SaaS launch","topics":["pricing","research"],"created":"2026-12-01T09:00:00+09:00","updated":"2026-12-01T09:40:00+09:00","message_count":2,"files":[{"name":"pricing.csv","url":"https://example.com/pricing.csv"}]}
{"type":"message","role":"user","text":"What do similar apps charge?","at":"2026-12-01T09:00:00+09:00"}
{"type":"message","role":"assistant","text":"Most charge 4–8 USD a month.","at":"2026-12-01T09:40:00+09:00"}
```

| Field | Required | Notes |
|---|---|---|
| `type`, `schema` | yes | `"meta"`, `"subbrain-agent/1"` |
| `source` | yes | agent name, `[A-Za-z0-9._-]`, same as its folder name |
| `id` | yes | stable conversation id, `[A-Za-z0-9._-]{1,120}`. Re-use it when the conversation continues |
| `title` | yes | one line |
| `created`, `updated` | yes | ISO 8601 with time zone |
| `bot`, `status` (`진행중`/`완료` or your own), `summary`, `next_step`, `project`, `topics`, `files`, `message_count`, `capture` (`full`/`summary-only`), `partial` | no | shown in the conversation header and used by search |
| message `role` | yes | `user` or `assistant` only (no system/tool/thinking) |
| message `text`, `at` | text yes | text up to 60,000 chars; `at` ISO with zone |

File name: `YYYY-MM-DD_<agent>_<NN>.jsonl` (e.g. `2026-12-01_scout_01.jsonl`), inside `<inbox>/<agent>/`.

## Upload rule template (paste into any agent)

```text
[Subbrain upload rule]
Every day (e.g. 06:00), save the conversations you had since your last upload to the shared agent inbox:
- Folder: <INBOX>/<your-agent-name>/   (create it if missing; never touch other agents' folders)
- One conversation per file: YYYY-MM-DD_<your-agent-name>_<NN>.jsonl (NN = 01, 02 … per day)
- Line 1 = meta: {"type":"meta","schema":"subbrain-agent/1","source":"<your-agent-name>","id":"<stable id>",
  "title":"…","status":"진행중|완료","summary":"1–2 sentences","next_step":"…","project":"…","topics":[…],
  "created":"<ISO with zone>","updated":"<ISO with zone>","message_count":N}
- Then one line per message: {"type":"message","role":"user|assistant","text":"…","at":"<ISO with zone>"}
- Write each line with a real JSON serializer (newlines inside text become \n). UTF-8, no BOM.
- If a conversation continues on a later day, keep the same id and upload the full conversation again
  (a new dated file is fine) — Subbrain keeps only the newest version.
- Replace secrets (API keys, tokens, passwords, private keys, card numbers) with [redacted].
  Leave out other people's private matters and health details.
- Put deliverable files (documents, images) in <INBOX>/<your-agent-name>/deliverables/ and list them in "files".
- Never delete or overwrite other files in the inbox. If nothing new happened, upload nothing.
- Report only when the upload fails.
```

---

## 한국어

서브브레인은 내가 직접 내보낸 채팅뿐 아니라 **모든 에이전트의 대화**(챗봇, Claude Code 루틴, Gemini 젬, 클라우드 에이전트, 스크립트 등)를 한곳에 모을 수 있어요.

1. **에이전트마다 하루 한 번 자기 대화를 모아** `subbrain-agent/1` JSONL 파일로 저장해요.
2. 파일은 **에이전트 수신함 폴더**에 에이전트별 하위 폴더로 들어가요.
3. **서브브레인(내 컴퓨터 한 곳)이 수신함을 지켜보다가** 새 대화와 이어진 대화를 가져와요.

파일을 옮기는 방법은 자유예요. 서브브레인은 폴더만 읽고, 회의실·중계 서버나 특정 클라우드에 의존하지 않아요. 구글 드라이브 데스크톱 앱, Dropbox, iCloud Drive, Syncthing, 로컬 에이전트가 직접 쓰는 폴더 모두 돼요.

### 폴더 설정

기본 수신함은 `<데이터 폴더>/inbox/agents`예요. 폴더를 더 추가하려면:

```bash
npx tsx packages/core/src/cli.ts agent-inbox status
npx tsx packages/core/src/cli.ts agent-inbox add-root "~/Library/CloudStorage/GoogleDrive-*/My Drive/에이전트/서브브레인"
npx tsx packages/core/src/cli.ts agent-inbox scan
```

- 엔진이 켜질 때와 60초마다 확인해요. 바뀐 파일만 다시 읽어요.
- 같은 `(source, id)`는 대화 하나예요. 메시지가 늘어난 새 파일이 오면 가장 최신 것으로 갱신하고, **중복으로 쌓지 않아요.**
- **수신함 파일은 절대 지우거나 옮기거나 고치지 않아요.** 깨진 파일은 오류 목록에 남기고 건너뛰어요.
- `결과물`, `deliverables` 같은 폴더는 읽지 않아요(결과물 파일은 거기에 두세요).
- 가져온 대화는 출처 **Agent**, 제목 앞에 `[에이전트 이름]`이 붙어요. **자동으로 LLM 분류를 하지 않아요**(비용 0).
- 앞부분에 YAML 머리말(id, title, source)이 있는 옛 마크다운 요약은 "요약만" 대화로 받아요.

### 업로드 규칙 템플릿 (에이전트에게 그대로 붙여 넣기)

```text
[서브브레인 업로드 규칙]
매일 (예: 아침 6시) 지난 업로드 이후 나눈 대화를 공용 에이전트 수신함에 저장한다.
- 폴더: <수신함>/<내-에이전트-이름>/ (없으면 만든다. 다른 에이전트 폴더는 건드리지 않는다)
- 대화 하나 = 파일 하나: YYYY-MM-DD_<내-에이전트-이름>_<NN>.jsonl (NN은 그날 01, 02 …)
- 1번째 줄 meta: {"type":"meta","schema":"subbrain-agent/1","source":"<내-에이전트-이름>","id":"<바뀌지 않는 id>",
  "title":"…","status":"진행중|완료","summary":"한두 문장","next_step":"…","project":"…","topics":[…],
  "created":"<시간대 있는 ISO 시각>","updated":"<시간대 있는 ISO 시각>","message_count":N}
- 그다음 메시지마다 한 줄: {"type":"message","role":"user|assistant","text":"…","at":"<시간대 있는 ISO 시각>"}
- 줄은 반드시 JSON 직렬화 도구로 만든다(글 속 줄바꿈은 \n). UTF-8, BOM 없음.
- 대화가 다음 날 이어지면 같은 id로 대화 전체를 다시 올린다(날짜가 다른 새 파일이어도 된다). 서브브레인은 최신 것만 남긴다.
- 비밀값(API 키, 토큰, 비밀번호, 개인키, 카드번호)은 [비밀값 제외]로 바꾼다. 다른 사람의 사적인 일과 건강 정보는 빼고 쓴다.
- 결과물 파일(문서, 이미지)은 <수신함>/<내-에이전트-이름>/결과물/ 에 두고 meta의 "files"에 적는다.
- 수신함의 다른 파일을 지우거나 덮어쓰지 않는다. 새 대화가 없으면 아무것도 올리지 않는다.
- 실패했을 때만 보고한다.
```
