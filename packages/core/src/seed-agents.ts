/**
 * 0.2.0 demo: fictional agent conversations written into <home>/inbox/agents/<agent>/ as subbrain-agent/1 files,
 * then imported through the real agent-inbox scanner. Made-up agents and projects only — no real data.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Core } from './core.ts';
import { scanAgentInbox, type AgentInboxScanResult } from './collector/agent-inbox.ts';
import { nowMs, toKstIso } from './util/time.ts';

type Msg = [role: 'user' | 'assistant', text: string];
interface DemoConv { agent: string; bot: string; id: string; daysAgo: number; title: string; status: '진행중' | '완료'; summary: string; next: string; project: string; topics: string[]; msgs: Msg[]; files?: Array<{ name: string; url?: string }> }

const EN: DemoConv[] = [
  { agent: 'scout', bot: 'Scout · research', id: 'scout__demo-01', daysAgo: 1, title: 'Competitor pricing scan for the launch page', status: '완료',
    summary: 'Compared five note-taking tools and suggested a two-tier price with a free plan capped at 50 notes.', next: 'Draft the pricing table copy', project: 'SaaS launch', topics: ['pricing', 'research'],
    msgs: [['user', 'Can you check what similar note apps charge?'], ['assistant', 'Five tools checked. Most charge 4–8 USD a month; two have a free tier.'], ['user', 'What would you pick for us?'], ['assistant', 'Free up to 50 notes, then 5 USD a month. Annual plan at 48 USD.']],
    files: [{ name: 'pricing-scan.csv' }] },
  { agent: 'forge', bot: 'Forge · coding routine', id: 'forge__demo-01', daysAgo: 0, title: 'Fix flaky login test in CI', status: '진행중',
    summary: 'The login test failed on slow runners because of a fixed 2 s wait; replaced it with a wait for the session cookie.', next: 'Watch the next 10 CI runs', project: 'SaaS launch', topics: ['ci', 'testing'],
    msgs: [['user', 'The login test keeps failing in CI.'], ['assistant', 'It sleeps 2 seconds instead of waiting for the session cookie. I switched it to wait for the cookie.'], ['user', 'Great, keep an eye on it.'], ['assistant', 'Will do. 3 green runs so far.']] },
  { agent: 'quill', bot: 'Quill · writing', id: 'quill__demo-01', daysAgo: 2, title: 'Newsletter issue 12 outline', status: '완료',
    summary: 'Outlined issue 12 around three reader questions about home servers.', next: 'Write the intro paragraph', project: 'Newsletter', topics: ['newsletter', 'writing'],
    msgs: [['user', 'Help me outline the next issue.'], ['assistant', 'Three reader questions make a good spine: backups, power use, and noise.'], ['user', 'Perfect.']] },
];
const KO: DemoConv[] = [
  { agent: 'scout', bot: '스카우트 · 조사', id: 'scout__demo-01', daysAgo: 1, title: '출시 페이지용 경쟁 서비스 가격 조사', status: '완료',
    summary: '메모 앱 다섯 개를 비교해 무료 50개 제한 + 월 5천 원 두 단계 가격을 제안했다.', next: '가격표 문구 초안 쓰기', project: '서비스 출시', topics: ['가격', '조사'],
    msgs: [['user', '비슷한 메모 앱들 가격 좀 알아봐 줘.'], ['assistant', '다섯 곳을 봤어요. 대부분 월 5천~1만 원이고 두 곳은 무료 요금제가 있어요.'], ['user', '우리는 어떻게 하면 좋을까?'], ['assistant', '메모 50개까지 무료, 그 뒤 월 5천 원을 추천해요.']],
    files: [{ name: '가격조사.csv' }] },
  { agent: 'forge', bot: '포지 · 코딩 루틴', id: 'forge__demo-01', daysAgo: 0, title: 'CI에서 가끔 실패하는 로그인 테스트 고치기', status: '진행중',
    summary: '느린 실행기에서 2초 고정 대기 때문에 실패해, 세션 쿠키를 기다리도록 바꿨다.', next: '다음 CI 10번 지켜보기', project: '서비스 출시', topics: ['CI', '테스트'],
    msgs: [['user', '로그인 테스트가 CI에서 자꾸 실패해.'], ['assistant', '쿠키를 기다리지 않고 2초만 쉬고 있었어요. 쿠키를 기다리게 고쳤어요.'], ['user', '좋아, 계속 지켜봐 줘.'], ['assistant', '지금까지 3번 연속 통과했어요.']] },
  { agent: 'quill', bot: '퀼 · 글쓰기', id: 'quill__demo-01', daysAgo: 2, title: '뉴스레터 12호 목차', status: '완료',
    summary: '홈서버 독자 질문 세 개로 12호 목차를 잡았다.', next: '도입 문단 쓰기', project: '뉴스레터', topics: ['뉴스레터', '글쓰기'],
    msgs: [['user', '다음 호 목차 같이 잡아 줘.'], ['assistant', '독자 질문 세 개(백업, 전기 사용량, 소음)로 뼈대를 잡으면 좋아요.'], ['user', '딱 좋다.']] },
];

export function demoAgentFiles(lang: 'ko' | 'en', now = nowMs()): Array<{ rel: string; text: string }> {
  const out: Array<{ rel: string; text: string }> = [];
  for (const c of lang === 'ko' ? KO : EN) {
    const start = now - c.daysAgo * 86_400_000 - 3 * 3_600_000;
    const at = (i: number) => toKstIso(start + i * 4 * 60_000);
    const day = at(0).slice(0, 10);
    // the "forge" conversation is uploaded twice (yesterday's partial file, today's full one) — the newest wins, no duplicate
    const versions = c.agent === 'forge' ? [c.msgs.length - 2, c.msgs.length] : [c.msgs.length];
    versions.forEach((n, v) => {
      const meta = { type: 'meta', schema: 'subbrain-agent/1', source: c.agent, bot: c.bot, id: c.id, title: c.title, status: c.status, summary: c.summary, next_step: c.next, project: c.project, topics: c.topics,
        created: at(0), updated: at(n - 1), message_count: n, files: c.files ?? [], capture: 'full', ...(n < c.msgs.length ? { partial: true } : {}) };
      const lines = [JSON.stringify(meta), ...c.msgs.slice(0, n).map(([role, text], i) => JSON.stringify({ type: 'message', role, text, at: at(i) }))];
      out.push({ rel: join(c.agent, day + '_' + c.agent + '_' + String(v + 1).padStart(2, '0') + '.jsonl'), text: lines.join('\n') + '\n' });
    });
  }
  return out;
}

export function seedAgentInbox(core: Core, lang: 'ko' | 'en'): AgentInboxScanResult {
  const root = join(core.home, 'inbox', 'agents');
  for (const f of demoAgentFiles(lang)) { mkdirSync(join(root, f.rel, '..'), { recursive: true }); writeFileSync(join(root, f.rel), f.text); }
  return scanAgentInbox(core, { roots: [root] });
}
