import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agentInboxStatus, parseAgentJsonl, parseAgentMarkdown, putAgentInboxConfig, resolveRoots, scanAgentInbox } from '../src/collector/agent-inbox.ts';
import { demoAgentFiles, seedAgentInbox } from '../src/seed-agents.ts';
import { makeCore } from './helpers.ts';

const meta = (o: Record<string, unknown> = {}) => JSON.stringify({ type: 'meta', schema: 'subbrain-agent/1', source: 'alpha', id: 'alpha__20260929-01', title: 'Plan the demo', status: '진행중', summary: 'A plan', next_step: 'Write it', project: 'Demo', topics: ['plan'], created: '2026-09-29T10:00:00+09:00', updated: '2026-09-29T10:05:00+09:00', ...o });
const msg = (role: string, text: string, at = '2026-09-29T10:01:00+09:00') => JSON.stringify({ type: 'message', role, text, at });

let ctx: Awaited<ReturnType<typeof makeCore>> | null = null;
afterEach(() => { ctx?.close(); ctx = null; });

describe('agent inbox (0.2.0)', () => {
  it('parses subbrain-agent/1 and rejects broken files with a reason', () => {
    const f = parseAgentJsonl([meta(), msg('user', 'hi'), 'not json', msg('tool', 'x'), msg('assistant', 'hello')].join('\n'), 'x.jsonl');
    expect(f.source).toBe('alpha'); expect(f.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(() => parseAgentJsonl('{"type":"meta","schema":"other"}', 'x.jsonl')).toThrow(/schema/);
    expect(() => parseAgentJsonl(meta(), 'x.jsonl')).toThrow(/no valid messages/);
    const md = parseAgentMarkdown('---\nid: conv_beta_1\nsource_ai: beta\ntitle: Old summary\nupdated: 2026-09-28T09:00:00+09:00\n---\n## Summary\n- done', 'a.md');
    expect(md.kind).toBe('markdown'); expect(md.source).toBe('beta');
    expect(() => parseAgentMarkdown('# just notes', 'n.md')).toThrow(/front matter/);
  });

  it('imports, upserts the newest version of the same id, never duplicates, keeps files', async () => {
    ctx = await makeCore();
    const { core, home, json } = ctx;
    const root = join(home, 'inbox', 'agents');
    mkdirSync(join(root, 'alpha'), { recursive: true });
    mkdirSync(join(root, 'alpha', '결과물'), { recursive: true });
    const f1 = join(root, 'alpha', '2026-09-29_alpha_01.jsonl');
    writeFileSync(f1, [meta(), msg('user', 'first'), msg('assistant', 'answer [비밀값 제외]')].join('\n') + '\n');
    writeFileSync(join(root, 'alpha', '결과물', 'data.jsonl'), 'not a conversation');
    writeFileSync(join(root, 'alpha', 'broken.jsonl'), '{oops');
    let r = scanAgentInbox(core);
    expect(r.conversationsNew).toBe(1); expect(r.errors).toBe(1);
    const conv = core.db.get<{ id: string; source_ai: string; capture_method: string; message_count: number; title: string }>("SELECT id, source_ai, capture_method, message_count, title FROM conversations WHERE source_id='alpha:alpha__20260929-01'")!;
    expect(conv.source_ai).toBe('agent'); expect(conv.capture_method).toBe('agent_inbox'); expect(conv.message_count).toBe(3); expect(conv.title).toBe('[alpha] Plan the demo');
    expect(String(core.db.value("SELECT content_md FROM messages WHERE conversation_id=? AND seq=3", conv.id))).toContain('[비밀값 제외]');
    // second scan: nothing re-read
    r = scanAgentInbox(core);
    expect(r.read).toBe(0); expect(r.conversationsNew + r.conversationsUpdated).toBe(0);
    // the same id uploaded again under a new name with more messages → update, still one conversation
    writeFileSync(join(root, 'alpha', '2026-09-30_alpha_01.jsonl'), [meta({ updated: '2026-09-30T08:00:00+09:00' }), msg('user', 'first'), msg('assistant', 'answer [비밀값 제외]'), msg('user', 'more', '2026-09-30T08:00:00+09:00')].join('\n'));
    r = scanAgentInbox(core);
    expect(r.conversationsUpdated).toBe(1);
    expect(Number(core.db.value("SELECT COUNT(*) FROM conversations WHERE source_ai='agent'"))).toBe(1);
    expect(Number(core.db.value('SELECT message_count FROM conversations WHERE id=?', conv.id))).toBe(4);
    // an older file touched later does not win
    appendFileSync(f1, '\n');
    r = scanAgentInbox(core);
    expect(Number(core.db.value('SELECT message_count FROM conversations WHERE id=?', conv.id))).toBe(4);
    // files are never removed; no LLM classification queued
    expect(readdirSync(join(root, 'alpha')).sort()).toEqual(['2026-09-29_alpha_01.jsonl', '2026-09-30_alpha_01.jsonl', 'broken.jsonl', '결과물']);
    expect(readFileSync(f1, 'utf8')).toContain('first');
    const st = await json('GET', '/agent-inbox');
    expect(st.status).toBe(200); expect(st.body.conversations).toBe(1); expect(st.body.byAgent).toEqual([{ agent: 'alpha', conversations: 1 }]); expect(st.body.badFiles).toBe(1);
  });

  it('supports several roots, wildcards and the config API', async () => {
    ctx = await makeCore();
    const { core, json } = ctx;
    const ext = mkdtempSync(join(tmpdir(), 'sb-ext-'));
    try {
      mkdirSync(join(ext, 'Sync-me', 'agents', 'beta'), { recursive: true });
      writeFileSync(join(ext, 'Sync-me', 'agents', 'beta', '2026-09-29_beta_01.jsonl'), [meta({ source: 'beta', id: 'beta__1' }), msg('user', 'q'), msg('assistant', 'a')].join('\n'));
      expect(resolveRoots(core, [join(ext, 'Sync-*', 'agents')])[0]!.paths).toEqual([join(ext, 'Sync-me', 'agents')]);
      const put = await json('PUT', '/agent-inbox/config', { roots: ['{home}/inbox/agents', join(ext, 'Sync-*', 'agents')] });
      expect(put.status).toBe(200);
      const sc = await json('POST', '/agent-inbox/scan');
      expect(sc.body.conversationsNew).toBe(1);
      expect(agentInboxStatus(core).byAgent).toEqual([{ agent: 'beta', conversations: 1 }]);
      expect((await json('PUT', '/agent-inbox/config', { bogus: 1 })).status).toBe(400);
      putAgentInboxConfig(core, { enabled: false });
    } finally { rmSync(ext, { recursive: true, force: true }); }
  });

  it('demo agent files are fictional and import cleanly (one conversation per id)', async () => {
    ctx = await makeCore();
    for (const lang of ['en', 'ko'] as const) {
      const files = demoAgentFiles(lang);
      expect(files.length).toBe(4);
      for (const f of files) expect(() => parseAgentJsonl(f.text, f.rel)).not.toThrow();
    }
    const r = seedAgentInbox(ctx.core, 'en');
    expect(r.errors).toBe(0);
    expect(Number(ctx.core.db.value("SELECT COUNT(*) FROM conversations WHERE source_ai='agent'"))).toBe(3);
  });
});
