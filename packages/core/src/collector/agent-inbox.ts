/**
 * Agent inbox (0.2.0): import conversations that your AI agents drop into one or more folders.
 *
 * Model: every agent (a chat bot, a Claude Code routine, a Gemini gem, a script ...) writes its own
 * conversations once a day as subbrain-agent/1 JSONL files into an "agent inbox" folder, one sub-folder per agent.
 * How the files get there is up to you (Google Drive for desktop, Dropbox, iCloud Drive, Syncthing, a folder a
 * local agent writes to directly ...). Subbrain only watches folders — it never talks to a relay server or a cloud API.
 *
 *  - Recursively scans the configured roots for *.jsonl (and, optionally, legacy *.md summaries with front matter)
 *    on start-up and every pollIntervalSec. Files are tracked in collector_files (source_ai='agent-inbox'), so a
 *    restart only re-reads files whose size/mtime changed, and unchanged content (same SHA-256) is skipped.
 *  - One conversation per (meta.source, meta.id). The same id may be uploaded again with more messages (even under
 *    another file name): the newest version (meta.updated, then message count) wins and is upserted — never duplicated.
 *  - Never deletes, moves or edits the inbox files. Bad files are recorded as errors and skipped.
 *  - New conversations land unclassified (rule status only, no LLM calls, zero cost).
 * Format: docs/agent-inbox.md
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { Core } from '../core.ts';
import { json, str } from '../db/db.ts';
import { upsertConversation } from '../services/imports.ts';
import type { NormalizedConversation } from '../importers/types.ts';
import { nowIso, toKstIso } from '../util/time.ts';

export const AGENT_SOURCE_AI = 'agent' as const;
export const AGENT_CAPTURE_METHOD = 'agent_inbox' as const;
export const AGENT_SCHEMAS = ['subbrain-agent/1', 'subbrain-grokbot/1'];
const TRACK = 'agent-inbox';
const ID_RE = /^[A-Za-z0-9._-]{1,120}$/;
const SOURCE_RE = /^[A-Za-z0-9._-]{1,60}$/;
const MAX_FILE_BYTES = 32 << 20;
const MAX_TEXT = 60_000;

export interface AgentInboxConfig {
  enabled: boolean;
  /** Folders to watch. '~' = home, '{home}' = Subbrain data folder, '*' inside one path segment is a wildcard. */
  roots: string[];
  pollIntervalSec: number;
  /** Also accept legacy Markdown summaries that start with YAML front matter (id + title). Low fidelity. */
  includeMarkdown: boolean;
  /** Folder names never scanned (deliverables, trash ...). */
  skipDirs: string[];
}
export const DEFAULT_AGENT_INBOX_CONFIG: AgentInboxConfig = {
  enabled: true,
  roots: ['{home}/inbox/agents'],
  pollIntervalSec: 60,
  includeMarkdown: true,
  skipDirs: ['결과물', 'deliverables', 'outputs', 'artifacts', 'attachments', 'node_modules', '.trash', '.Trash'],
};

export interface AgentConversationFile {
  kind: 'jsonl' | 'markdown';
  source: string; bot: string | null; id: string; title: string;
  status: string | null; summary: string | null; nextStep: string | null; project: string | null; topics: string[];
  files: Array<{ name: string; url?: string }>;
  created: string | null; updated: string | null;
  messages: Array<{ role: 'user' | 'assistant'; text: string; at: string | null }>;
  partial: boolean; capture: string | null;
}
export interface AgentInboxError { file: string; message: string; at: string }
export interface AgentInboxScanResult { files: number; read: number; skippedUnchanged: number; errors: number; conversationsNew: number; conversationsUpdated: number; conversationsUnchanged: number; changed: string[] }

// ── state (collector_state, key prefix agentInbox:)
function getState<T>(core: Core, key: string, dflt: T): T { return json<T>(core.db.value<string>('SELECT value_json FROM collector_state WHERE key=?', 'agentInbox:' + key), dflt); }
function setState(core: Core, key: string, v: unknown): void { core.db.run('INSERT INTO collector_state(key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json', 'agentInbox:' + key, JSON.stringify(v)); }
function pushError(core: Core, e: AgentInboxError): void { setState(core, 'errors', [e, ...getState<AgentInboxError[]>(core, 'errors', []).filter((x) => x.file !== e.file)].slice(0, 20)); }

export function agentInboxConfig(core: Core): AgentInboxConfig {
  const saved = getState<Partial<AgentInboxConfig>>(core, 'config', {});
  const cfg = { ...DEFAULT_AGENT_INBOX_CONFIG, ...saved };
  const env = process.env.SUBBRAIN_AGENT_INBOX;
  if (env && !saved.roots) cfg.roots = env.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  return cfg;
}
export function putAgentInboxConfig(core: Core, patch: Partial<AgentInboxConfig>): AgentInboxConfig {
  const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as Partial<AgentInboxConfig>;
  if (clean.roots) clean.roots = clean.roots.map((r) => r.trim()).filter(Boolean);
  if (clean.pollIntervalSec !== undefined) clean.pollIntervalSec = Math.max(10, Math.round(clean.pollIntervalSec));
  setState(core, 'config', { ...getState<Partial<AgentInboxConfig>>(core, 'config', {}), ...clean });
  return agentInboxConfig(core);
}

// ── roots
const globRe = (seg: string) => new RegExp('^' + seg.replace(/[.+^\${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
/** '~', '{home}' and one-segment wildcards → existing absolute folders */
export function resolveRoots(core: Core, roots: string[]): Array<{ pattern: string; paths: string[] }> {
  return roots.map((pattern) => {
    let p = pattern.replace(/^\{home\}/, core.home);
    if (p === '~' || p.startsWith('~/')) p = join(homedir(), p.slice(1));
    p = resolve(p);
    if (!/[*?]/.test(p)) return { pattern, paths: existsSync(p) ? [p] : [] };
    const parts = p.split(sep);
    let cur = [parts[0] === '' ? sep : parts[0]!];
    for (const seg of parts.slice(1)) {
      if (!seg) continue;
      const next: string[] = [];
      for (const base of cur) {
        if (/[*?]/.test(seg)) {
          const re = globRe(seg);
          try { for (const e of readdirSync(base, { withFileTypes: true })) if (e.isDirectory() && re.test(e.name)) next.push(join(base, e.name)); } catch { /* unreadable */ }
        } else if (existsSync(join(base, seg))) next.push(join(base, seg));
      }
      cur = next;
      if (!cur.length) break;
    }
    return { pattern, paths: cur };
  });
}

/** *.jsonl (+ *.md) under a root, skipping hidden files and skipDirs */
export function listAgentFiles(root: string, cfg: Pick<AgentInboxConfig, 'includeMarkdown' | 'skipDirs'>): string[] {
  const out: string[] = [];
  const skip = new Set(cfg.skipDirs);
  const walk = (dir: string, depth: number) => {
    if (depth > 8) return;
    let ents; try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.')) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (!skip.has(e.name)) walk(p, depth + 1); }
      else if (e.isFile() && (e.name.endsWith('.jsonl') || (cfg.includeMarkdown && e.name.endsWith('.md') && !/^readme/i.test(e.name)))) out.push(p);
    }
  };
  walk(root, 0);
  return out.sort();
}

// ── parsing
const isIso = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v));
const kst = (v: unknown): string | null => (isIso(v) ? toKstIso(Date.parse(v)) : null);
const s = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const clip = (t: string) => (t.length > MAX_TEXT ? t.slice(0, MAX_TEXT) + '\n…[truncated: ' + t.length + ' chars]' : t);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : []);
const fileList = (v: unknown): Array<{ name: string; url?: string }> => (Array.isArray(v) ? v.flatMap((f) => (f && typeof f === 'object' && typeof (f as { name?: unknown }).name === 'string' ? [{ name: String((f as { name: string }).name), ...(typeof (f as { url?: unknown }).url === 'string' ? { url: String((f as { url: string }).url) } : {}) }] : [])) : []);
const dateStr = (v: unknown): unknown => (v instanceof Date ? v.toISOString() : v);

/** The folder right under the inbox root is the agent name when a file does not say (legacy files) */
function folderSource(path: string, root: string | null): string | null {
  if (!root) return null;
  const rel = path.slice(root.length + 1).split(sep);
  return rel.length > 1 && SOURCE_RE.test(rel[0]!) ? rel[0]! : null;
}

/** Parse one subbrain-agent/1 JSONL text. Throws Error with a readable message when the file is unusable. */
export function parseAgentJsonl(text: string, fileName: string, fallbackSource: string | null = null): AgentConversationFile {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const lines = text.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim());
  if (!lines.length) throw new Error('empty file');
  let meta: Record<string, unknown>;
  try { meta = JSON.parse(lines[0]!); } catch { throw new Error('line 1 is not JSON'); }
  if (!meta || typeof meta !== 'object' || meta.type !== 'meta') throw new Error('line 1 must be {"type":"meta",…}');
  if (!AGENT_SCHEMAS.includes(String(meta.schema))) throw new Error('unknown schema ' + JSON.stringify(meta.schema) + ' (expected subbrain-agent/1)');
  const id = s(meta.id) ?? basename(fileName).replace(/\.jsonl$/, '');
  if (!ID_RE.test(id)) throw new Error('meta.id must be 1-120 chars of A-Z a-z 0-9 . _ -');
  const source = s(meta.source) ?? (meta.schema === 'subbrain-grokbot/1' ? 'grokbot' : fallbackSource);
  if (!source || !SOURCE_RE.test(source)) throw new Error('meta.source is missing or invalid');
  const title = s(meta.title);
  if (!title) throw new Error('meta.title is empty');
  const messages: AgentConversationFile['messages'] = [];
  for (const l of lines.slice(1)) {
    let m: Record<string, unknown>; try { m = JSON.parse(l); } catch { continue; } // a broken line is skipped, not fatal
    if (!m || m.type !== 'message' || (m.role !== 'user' && m.role !== 'assistant') || typeof m.text !== 'string' || !m.text.trim()) continue;
    messages.push({ role: m.role, text: clip(m.text.trim()), at: kst(m.at) });
  }
  if (!messages.length) throw new Error('no valid messages');
  return {
    kind: 'jsonl', source, bot: s(meta.bot), id, title: title.replace(/\s*\n\s*/g, ' '),
    status: s(meta.status), summary: s(meta.summary), nextStep: s(meta.next_step), project: s(meta.project), topics: strList(meta.topics), files: fileList(meta.files),
    created: kst(meta.created ?? meta.created_at) ?? messages.find((m) => m.at)?.at ?? null,
    updated: kst(meta.updated ?? meta.updated_at) ?? [...messages].reverse().find((m) => m.at)?.at ?? null,
    messages, partial: meta.partial === true, capture: s(meta.capture),
  };
}

/** Legacy Markdown summary: YAML front matter (id, title, source/source_ai, summary …) + body → one assistant message */
export function parseAgentMarkdown(text: string, fileName: string, fallbackSource: string | null = null): AgentConversationFile {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error('markdown without front matter (not a conversation summary)');
  let fm: Record<string, unknown>;
  try { fm = (parseYaml(m[1]!) ?? {}) as Record<string, unknown>; } catch { throw new Error('front matter is not valid YAML'); }
  const id = s(fm.id) ?? basename(fileName).replace(/\.md$/, '').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 120);
  if (!ID_RE.test(id)) throw new Error('front matter id is invalid');
  const source = s(fm.source) ?? s(fm.source_ai) ?? fallbackSource;
  if (!source || !SOURCE_RE.test(source)) throw new Error('front matter source is missing');
  const title = s(fm.title);
  if (!title) throw new Error('front matter title is empty');
  const body = m[2]!.trim();
  if (!body && !s(fm.summary)) throw new Error('empty summary');
  const created = kst(dateStr(fm.created));
  const updated = kst(dateStr(fm.updated)) ?? created;
  return {
    kind: 'markdown', source, bot: s(fm.bot), id, title, status: s(fm.status), summary: s(fm.summary), nextStep: s(fm.next_step), project: s(fm.project),
    topics: strList(fm.topics), files: [], created, updated,
    messages: [{ role: 'assistant', text: clip(body || String(fm.summary)), at: updated }], partial: true, capture: 'summary-only',
  };
}

/** sourceId inside Subbrain: "<agent>:<id>" so two agents can never collide */
export const agentKey = (f: Pick<AgentConversationFile, 'source' | 'id'>) => f.source + ':' + f.id;

export function toNormalized(f: AgentConversationFile): NormalizedConversation {
  const head = [
    'Agent conversation · ' + f.source + (f.bot ? ' (' + f.bot + ')' : '') + (f.kind === 'markdown' || f.capture === 'summary-only' ? ' · summary only' : '') + (f.partial ? ' · partial' : ''),
    f.status ? 'Status: ' + f.status : null,
    f.summary ? 'Summary: ' + f.summary : null,
    f.nextStep ? 'Next step: ' + f.nextStep : null,
    f.project ? 'Project: ' + f.project : null,
    f.topics.length ? 'Topics: ' + f.topics.join(', ') : null,
    f.files.length ? 'Files: ' + f.files.map((x) => (x.url ? x.name + ' <' + x.url + '>' : x.name)).join(' · ') : null,
  ].filter(Boolean).join('\n');
  const label = f.bot ?? f.source;
  return {
    sourceAi: AGENT_SOURCE_AI, sourceId: agentKey(f), url: f.files.find((x) => x.url)?.url ?? null,
    title: f.title.startsWith('[' + label + ']') ? f.title : '[' + label + '] ' + f.title,
    createdAt: f.created, updatedAt: f.updated,
    messages: [{ role: 'system', content: head, createdAt: f.created }, ...f.messages.map((m) => ({ role: m.role, content: m.text, createdAt: m.at }))],
    archived: false, inServiceProject: false, hasUnextractedArtifact: false,
  };
}

interface FileRec { mtimeMs: number; hash: string; key: string | null; updated: string | null; count: number; kind: 'jsonl' | 'markdown' | null; root: string | null }
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const newer = (a: FileRec, b: FileRec) => (a.updated ?? '').localeCompare(b.updated ?? '') || a.count - b.count || (a.kind === 'jsonl' ? 1 : 0) - (b.kind === 'jsonl' ? 1 : 0);

function parseFile(path: string, root: string | null): AgentConversationFile {
  const text = readFileSync(path, 'utf8');
  const fb = folderSource(path, root);
  return path.endsWith('.md') ? parseAgentMarkdown(text, basename(path), fb) : parseAgentJsonl(text, basename(path), fb);
}

/** One scan over all roots (or the given files). Safe to call any time; idempotent. */
export function scanAgentInbox(core: Core, opts: { roots?: string[]; files?: string[] } = {}): AgentInboxScanResult {
  const db = core.db;
  const cfg = agentInboxConfig(core);
  const res: AgentInboxScanResult = { files: 0, read: 0, skippedUnchanged: 0, errors: 0, conversationsNew: 0, conversationsUpdated: 0, conversationsUnchanged: 0, changed: [] };
  const targets: Array<{ path: string; root: string | null }> = opts.files?.length
    ? opts.files.map((f) => ({ path: resolve(f), root: null }))
    : resolveRoots(core, opts.roots ?? cfg.roots).flatMap((r) => r.paths).flatMap((root) => listAgentFiles(root, cfg).map((path) => ({ path, root })));
  const dirty = new Set<string>();
  for (const { path, root } of targets) {
    res.files++;
    let st; try { st = statSync(path); } catch { continue; }
    if (st.size > MAX_FILE_BYTES) { res.errors++; pushError(core, { file: path, message: 'file larger than 32 MB — skipped', at: nowIso() }); continue; }
    const inode = st.dev + ':' + st.ino;
    const row = db.get<{ inode: string | null; size: number; state_json: string | null; error: string | null }>('SELECT inode,size,state_json,error FROM collector_files WHERE path=?', path);
    const prev = row ? json<FileRec | null>(row.state_json, null) : null;
    if (row && prev && row.inode === inode && Number(row.size) === st.size && prev.mtimeMs === st.mtimeMs) { res.skippedUnchanged++; continue; }
    let buf: Buffer; try { buf = readFileSync(path); } catch (e) { res.errors++; pushError(core, { file: path, message: String(e), at: nowIso() }); continue; }
    const hash = sha(buf);
    const save = (rec: FileRec, error: string | null) => db.run(
      'INSERT INTO collector_files(path,source_ai,inode,size,offset,session_key,is_subagent,state_json,lines,updated_at,error) VALUES (?,?,?,?,?,?,0,?,?,?,?) ON CONFLICT(path) DO UPDATE SET inode=excluded.inode,size=excluded.size,offset=excluded.offset,session_key=excluded.session_key,state_json=excluded.state_json,lines=excluded.lines,updated_at=excluded.updated_at,error=excluded.error',
      path, TRACK, inode, st.size, st.size, rec.key, JSON.stringify(rec), rec.count, nowIso(), error);
    if (prev && prev.hash === hash) { save({ ...prev, mtimeMs: st.mtimeMs }, str(row?.error)); res.skippedUnchanged++; continue; }
    res.read++;
    try {
      const f = parseFile(path, root);
      const key = agentKey(f);
      save({ mtimeMs: st.mtimeMs, hash, key, updated: f.updated, count: f.messages.length, kind: f.kind, root }, null);
      dirty.add(key);
      if (prev?.key && prev.key !== key) dirty.add(prev.key);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      save({ mtimeMs: st.mtimeMs, hash, key: null, updated: null, count: 0, kind: null, root }, message);
      // Markdown that simply is not a summary (notes, rules) is ignored quietly
      if (!(path.endsWith('.md') && /front matter \(not/.test(message))) { res.errors++; pushError(core, { file: path, message, at: nowIso() }); }
    }
  }
  // For every touched conversation, the newest file wins
  for (const key of dirty) {
    const cands = db.all<{ path: string; state_json: string }>('SELECT path, state_json FROM collector_files WHERE source_ai=? AND session_key=? AND error IS NULL', TRACK, key)
      .map((r) => ({ path: r.path, rec: json<FileRec | null>(r.state_json, null) }))
      .filter((c): c is { path: string; rec: FileRec } => !!c.rec && existsSync(c.path))
      .sort((a, b) => newer(b.rec, a.rec));
    const best = cands[0];
    if (!best) continue;
    try {
      const f = parseFile(best.path, best.rec.root);
      const r = upsertConversation(core, toNormalized(f), { importId: null, rawPath: best.path, captureMethod: AGENT_CAPTURE_METHOD as never });
      if (r.state === 'new') res.conversationsNew++; else if (r.state === 'updated') res.conversationsUpdated++; else res.conversationsUnchanged++;
      if (r.state !== 'unchanged') res.changed.push(r.conversationId);
    } catch (e) { res.errors++; pushError(core, { file: best.path, message: e instanceof Error ? e.message : String(e), at: nowIso() }); }
  }
  setState(core, 'lastScan', { at: nowIso(), ...res, changed: res.changed.length });
  return res;
}

export function agentInboxStatus(core: Core, watching = false) {
  const cfg = agentInboxConfig(core);
  const agg = core.db.get<{ n: number; bad: number | null; last: string | null }>('SELECT COUNT(*) n, SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) bad, MAX(updated_at) last FROM collector_files WHERE source_ai=?', TRACK)!;
  const bySource = core.db.all<{ agent: string; n: number }>("SELECT substr(source_id, 1, instr(source_id, ':') - 1) agent, COUNT(*) n FROM conversations WHERE source_ai=? GROUP BY 1 ORDER BY 1", AGENT_SOURCE_AI);
  return {
    config: cfg, watching,
    roots: resolveRoots(core, cfg.roots).map((r) => ({ pattern: r.pattern, resolved: r.paths, exists: r.paths.length > 0 })),
    files: Number(agg.n), badFiles: Number(agg.bad ?? 0), lastFileAt: agg.last ?? null,
    conversations: bySource.reduce((a, x) => a + Number(x.n), 0), byAgent: bySource.map((x) => ({ agent: x.agent, conversations: Number(x.n) })),
    lastScan: getState<Record<string, unknown> | null>(core, 'lastScan', null),
    errors: getState<AgentInboxError[]>(core, 'errors', []),
  };
}

/** Periodic scanner (cloud-sync folders do not reliably emit file events, so polling only) */
export class AgentInboxWatcher {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  constructor(private core: Core) {}
  get watching(): boolean { return this.timer !== null; }
  sync(): void {
    this.stop();
    const cfg = agentInboxConfig(this.core);
    if (!cfg.enabled) return;
    this.timer = setInterval(() => this.tick(), cfg.pollIntervalSec * 1000);
    this.timer.unref?.();
    setTimeout(() => { if (this.timer) this.tick(); }, 2000).unref?.();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
  tick(): AgentInboxScanResult | null {
    if (this.busy) return null;
    this.busy = true;
    try {
      const r = scanAgentInbox(this.core);
      if (r.conversationsNew || r.conversationsUpdated) console.log('[subbrain] agent inbox: +' + r.conversationsNew + ' new, ' + r.conversationsUpdated + ' updated conversations');
      return r;
    } catch (e) { console.warn('[subbrain] agent inbox scan failed: ' + (e instanceof Error ? e.message : String(e))); return null; }
    finally { this.busy = false; }
  }
}
const WATCHERS = new WeakMap<Core, AgentInboxWatcher>();
export function agentInboxFor(core: Core): AgentInboxWatcher {
  let w = WATCHERS.get(core);
  if (!w) { w = new AgentInboxWatcher(core); WATCHERS.set(core, w); }
  return w;
}
