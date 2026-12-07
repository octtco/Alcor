export type Locale = 'zh' | 'en';
export type TempoMode = 'cautious' | 'balanced' | 'autonomous';

export interface ArtifactLink {
  kind: 'approval' | 'branch' | 'space';
  targetId: string;
  title: string;
  meta: string;
  cta: string;
}

export interface ChatTurn {
  id: string;
  role: 'user' | 'assistant' | 'distill';
  time: string;
  paragraphs: string[];
  artifacts?: ArtifactLink[];
  distill?: {
    branchId: string;
    topic: string;
    spaceTitle?: string;
    summary: string;
  };
}

export interface ThreadRecord {
  id: string;
  title: string;
  updatedAt: string;
  turns: ChatTurn[];
}

export interface SideBranch {
  id: string;
  parentThreadId: string;
  anchorTurnId?: string;
  anchorExcerpt?: string;
  topic: string;
  status: 'active' | 'distilled';
  spaceId?: string;
  turns: ChatTurn[];
}

export interface PulseItem {
  id: string;
  day: string;
  time: string;
  kind: 'reading' | 'organize' | 'quiet';
  kindLabel: string;
  title: string;
  body: string;
  reaction?: 'more' | 'noted';
  linkedApprovalId?: string;
  linkedSpaceId?: string;
}

export interface SpaceRecord {
  id: string;
  owner: 'user' | 'agent';
  title: string;
  subtitle: string;
  repoLabel?: string;
  accessLabel?: string;
  brief: string;
  checklist: Array<{ id: string; text: string; done: boolean }>;
  docs: Array<{ id: string; title: string; version: string; summary: string; content: string }>;
}

export interface ApprovalRecord {
  id: string;
  kind: 'style' | 'code';
  kindLabel: string;
  targetFile: string;
  title: string;
  summary: string;
  time: string;
  hash: string;
  status: 'pending' | 'approved' | 'deferred';
  trialHours?: { current: number; total: number };
  metrics: Array<{ label: string; value: string; accent?: boolean }>;
  diffLang: string;
  diffLines: string[];
}

export interface ExperimentRecord {
  id: string;
  module: string;
  status: 'live_trial' | 'promoted' | 'recorded';
  baselineHash: string;
  time: string;
  hypothesis: string;
  trialHours?: { current: number; total: number };
  splits: Array<{
    split: string;
    before: string;
    after: string;
    delta: string;
    mrr: string;
    resurrection: string;
    tokens: string;
  }>;
  diffLines?: string[];
}

export interface StarterPrompt {
  id: string;
  kind: 'space' | 'approval' | 'reading' | 'branch';
  title: string;
  meta: string;
  prompt: string;
}

export const RECALL_SERIES = [
  { label: 'Base', val: 71.4, h: 8 },
  { label: 'E01', val: 72.1, h: 9 },
  { label: 'E02', val: 70.3, h: 6 },
  { label: 'E03', val: 74.2, h: 11 },
  { label: 'E04', val: 76.1, h: 13 },
  { label: 'E05', val: 78.0, h: 15 },
];

export const TRACE_ROWS = [
  { id: 'tr-1', slot: '主对话', model: 'gpt-5.4', latency: '1.12 s', tokens: '1,420 / 318', cost: '$0.0042', time: '10:12' },
  { id: 'tr-2', slot: '后台整理', model: 'gpt-5.4-mini', latency: '0.68 s', tokens: '940 / 184', cost: '$0.0014', time: '09:44' },
  { id: 'tr-3', slot: '记忆检索', model: 'text-embedding-3', latency: '0.19 s', tokens: '425 / 0', cost: '$0.0002', time: '09:40' },
  { id: 'tr-4', slot: '巡检判断', model: 'gpt-5.4-mini', latency: '0.84 s', tokens: '1,180 / 126', cost: '$0.0013', time: '09:20' },
];

export function createSeedData(locale: Locale) {
  if (locale === 'en') {
    const threads: ThreadRecord[] = [
      {
        id: 'main',
        title: 'Daily Conversation',
        updatedAt: '10:12',
        turns: [
          {
            id: 'u1',
            role: 'user',
            time: '09:58',
            paragraphs: [
              'Two things are queued this week: the retrieval ranking replay and the offline voice sync queue. Which is better to close first?',
            ],
          },
          {
            id: 'a1',
            role: 'assistant',
            time: '09:59',
            paragraphs: [
              'Close **retrieval ranking** first, then tackle the voice queue.',
              'The isolated replay for `memory.ts` already finished across all three splits and only needs a quick check on short CJK edge cases. The Watch reconnect sequencing touches transport order and fits a quiet, uninterrupted block.',
            ],
            artifacts: [
              {
                kind: 'space',
                targetId: 'sp-voice',
                title: 'Voice Capture & Offline Sync',
                meta: '2 of 4 checklist items done',
                cta: 'Open space',
              },
            ],
          },
          {
            id: 'd1',
            role: 'distill',
            time: '10:03',
            paragraphs: [],
            distill: {
              branchId: 'br-weekend',
              topic: 'Weekend focus blocks',
              spaceTitle: 'Voice Capture & Offline Sync',
              summary:
                'Reserve Saturday morning for Watch offline reconnect sequencing; keep Friday evening light with a single end-of-day check-in.',
            },
          },
          {
            id: 'u2',
            role: 'user',
            time: '10:11',
            paragraphs: [
              'Agreed — let us review the memory.ts replay first and decide tonight whether to promote it.',
            ],
          },
          {
            id: 'a2',
            role: 'assistant',
            time: '10:12',
            paragraphs: [
              'Recorded. Held-out recall moved from **71.4% to 78.0%** with **0.0%** revoked-fact resurrection and only **+5** average context tokens.',
              'You can inspect the diff right beside this conversation or pull open the active side chat on short-query edge cases without cluttering the main thread.',
            ],
            artifacts: [
              {
                kind: 'approval',
                targetId: 'apr-2',
                title: 'src/agent/memory.ts',
                meta: 'Held-out +6.6pp, 18h of 48h trial',
                cta: 'Inspect diff',
              },
              {
                kind: 'branch',
                targetId: 'br-edge',
                title: 'Short-query edge samples',
                meta: '2 notes in parallel branch',
                cta: 'Open branch',
              },
            ],
          },
        ],
      },
      {
        id: 't-watch',
        title: 'Watch Reconnect Sequencing',
        updatedAt: 'Yesterday',
        turns: [
          {
            id: 'wu1',
            role: 'user',
            time: 'Yesterday',
            paragraphs: [
              'When audio chunks resume on weak cellular after a tunnel drop, should ordering rely on wall-clock timestamps or a monotonic chunk index?',
            ],
          },
          {
            id: 'wa1',
            role: 'assistant',
            time: 'Yesterday',
            paragraphs: [
              'Use a **session-scoped monotonic sequence index** as the primary ordering key and keep device wall-clock time as display metadata only.',
              'Watch clocks can drift slightly across sleep transitions; monotonic sequence numbers guarantee lossless reassembly even across out-of-order retries.',
            ],
          },
        ],
      },
      {
        id: 't-new',
        title: 'New Thread',
        updatedAt: 'Now',
        turns: [],
      },
    ];

    const branches: SideBranch[] = [
      {
        id: 'br-edge',
        parentThreadId: 'main',
        anchorTurnId: 'a2',
        anchorExcerpt: 'Held-out recall moved from 71.4% to 78.0% with 0.0% revoked-fact resurrection...',
        topic: 'Short-query edge samples',
        status: 'active',
        turns: [
          {
            id: 'bu1',
            role: 'user',
            time: '10:14',
            paragraphs: ['Did 2–3 character CJK queries resurface any previously corrected habits?'],
          },
          {
            id: 'ba1',
            role: 'assistant',
            time: '10:14',
            paragraphs: [
              'Checked all 2–4 character CJK slices: the 2-gram weight caught 3 additional valid hits, while every `revoked` memory stayed blocked at the filter layer (0.0% resurrection).',
            ],
          },
        ],
      },
      {
        id: 'br-weekend',
        parentThreadId: 'main',
        topic: 'Weekend focus blocks',
        status: 'distilled',
        spaceId: 'sp-voice',
        turns: [
          {
            id: 'bw1',
            role: 'user',
            time: '10:01',
            paragraphs: ['Where should the Watch offline sync block sit over the weekend?'],
          },
          {
            id: 'bw2',
            role: 'assistant',
            time: '10:02',
            paragraphs: [
              'Saturday 09:30–12:00 gives an uninterrupted 2.5-hour window; distilled into your Voice Capture space.',
            ],
          },
        ],
      },
    ];

    const pulse: PulseItem[] = [
      {
        id: 'm1',
        day: 'Today',
        time: '09:20',
        kind: 'reading',
        kindLabel: 'Reading',
        title: 'Single-cue evening recall outperforms long daily checklists',
        body: 'Came across a note on episodic compression: recalling only the one moment worth keeping before sleep lowers retrieval interference and improves next-day recall stability. Drafted a gentle update to STYLE.md awaiting your review.',
        reaction: 'more',
        linkedApprovalId: 'apr-1',
      },
      {
        id: 'm2',
        day: 'Yesterday',
        time: '21:15',
        kind: 'organize',
        kindLabel: 'Organized',
        title: 'Grouped scattered Watch reconnect edge cases into one space',
        body: 'Collected the weak-network audio retry notes from Tuesday through last night into the Voice Capture & Offline Sync space and highlighted two reproducible boundary cases.',
        linkedSpaceId: 'sp-voice',
      },
      {
        id: 'm3',
        day: 'Wednesday',
        time: '16:08',
        kind: 'quiet',
        kindLabel: 'Quiet check',
        title: 'Two routine background checks found nothing requiring interruption',
        body: 'Stayed quiet as agreed.',
      },
    ];

    const spaces: SpaceRecord[] = [
      {
        id: 'sp-voice',
        owner: 'user',
        title: 'Voice Capture & Offline Sync',
        subtitle: 'Apple Watch local buffering, weak-network chunk recovery, timeline alignment',
        repoLabel: 'personal-agent/watch-sync',
        accessLabel: 'Read & Write',
        brief:
          'Goal: keep commute voice memos reliable across elevator and subway drops without duplicating transcript segments.\n\nCurrent focus: lock monotonic sequence numbering before re-testing background URLSession retries.',
        checklist: [
          { id: 'c1', text: 'Define session-scoped monotonic chunk index schema', done: true },
          { id: 'c2', text: 'Verify deduplication on overlapping retry packets', done: true },
          { id: 'c3', text: 'Run 20-minute subway drop replay test', done: false },
          { id: 'c4', text: 'Document battery impact under continuous buffering', done: false },
        ],
        docs: [
          {
            id: 'doc-1',
            title: 'Reconnect state machine draft',
            version: 'v2',
            summary: 'Retry backoff table and chunk checksum handoff',
            content:
              'State: IDLE -> BUFFERING -> FLUSHING -> ACKED\nBackoff: 2s, 5s, 15s (capped)\nOrdering key: (session_id, seq_no) with SHA-256 segment digest.',
          },
          {
            id: 'doc-2',
            title: 'Weekend focus blocks',
            version: 'v1',
            summary: 'Distilled from parallel side chat',
            content:
              'Saturday 09:30–12:00 reserved for Watch offline sequencing. Friday evening kept quiet.',
          },
        ],
      },
      {
        id: 'sp-reading',
        owner: 'user',
        title: 'Long-term Memory & Reading Notes',
        subtitle: 'Episodic compression, recall evaluation, and personal cadence',
        brief:
          'Collect lightweight mechanisms that improve long-horizon personal recall without turning daily reflection into a chore.',
        checklist: [
          { id: 'r1', text: 'Test single-question evening prompt for 7 days', done: false },
          { id: 'r2', text: 'Compare CJK bigram weighting on 30-day archive', done: true },
        ],
        docs: [
          {
            id: 'doc-3',
            title: 'Evening single-cue note',
            version: 'v1',
            summary: 'Why one vivid anchor beats a 5-item checklist',
            content:
              'Reducing nightly prompts to one open anchor lowers friction and yields higher signal summaries.',
          },
        ],
      },
      {
        id: 'sp-agent-mem',
        owner: 'agent',
        title: 'Retrieval Self-Maintenance',
        subtitle: 'Agent-maintained isolated replay notes and benchmark hygiene',
        repoLabel: 'personal-agent/assistant',
        accessLabel: 'Isolated Copy',
        brief:
          'All retrieval ranking changes run in an isolated copy against dev, frozen_regression, and held_out before surfacing in Approvals.',
        checklist: [
          { id: 'a1', text: 'Verify zero resurrection across revoked facts', done: true },
          { id: 'a2', text: 'Observe 48h live trial stability on memory.ts', done: false },
        ],
        docs: [],
      },
    ];

    const approvals: ApprovalRecord[] = [
      {
        id: 'apr-1',
        kind: 'style',
        kindLabel: 'Cognition Profile',
        targetFile: 'STYLE.md',
        title: 'Simplify evening check-in to a single prompt',
        summary:
          'Replace three parallel nightly questions with one calm prompt to reduce pre-sleep friction.',
        time: 'Today 09:24',
        hash: '9e2c4b8f1a7740c91e3a812d0f4e11ab92014c8f',
        status: 'pending',
        metrics: [
          { label: 'Origin', value: 'Morning reading note' },
          { label: 'Scope', value: 'Conversations after 22:00' },
          { label: 'Rollback', value: 'Local snapshot ready' },
        ],
        diffLang: 'markdown',
        diffLines: [
          '- Evening check-in asks: completed items, mood score, and three tasks for tomorrow.',
          '+ When opening an evening reflection, ask only: "What is the one thing worth keeping from today?"',
        ],
      },
      {
        id: 'apr-2',
        kind: 'code',
        kindLabel: 'Code Promotion',
        targetFile: 'src/agent/memory.ts',
        title: 'Add lightweight 2-gram weight for short CJK queries',
        summary:
          'Completed three-split isolated replay. Currently in hour 18 of a 48-hour observation window; promote early if verified.',
        time: 'Today 09:44',
        hash: '4b7d10e98c31a5f2b0947d112a6c8e0f5392a14c',
        status: 'pending',
        trialHours: { current: 18, total: 48 },
        metrics: [
          { label: 'Held-out recall', value: '+6.6pp', accent: true },
          { label: 'Resurrection', value: '0.0%' },
          { label: 'Context delta', value: '+5 tokens' },
        ],
        diffLang: 'typescript',
        diffLines: [
          '  const bm25 = scoreTokens(q, d);',
          '+ const boost = shortQ(q) ? bigram(q, d) * 0.28 : 0;',
          '+ const combined = bm25 + boost;',
        ],
      },
    ];

    const experiments: ExperimentRecord[] = [
      {
        id: 'exp-204',
        module: 'src/agent/memory.ts',
        status: 'live_trial',
        baselineHash: 'a4e91c0f82',
        time: 'Today 09:42',
        hypothesis:
          'Add a lightweight 2-gram boost for CJK queries under 3 characters to raise short-term recall without leaking revoked facts.',
        trialHours: { current: 18, total: 48 },
        splits: [
          { split: 'dev', before: '73.2%', after: '80.5%', delta: '+7.3pp', mrr: '0.76 -> 0.82', resurrection: '0.0%', tokens: '412 -> 418' },
          { split: 'frozen_regression', before: '76.0%', after: '78.4%', delta: '+2.4pp', mrr: '0.79 -> 0.81', resurrection: '0.0%', tokens: '398 -> 401' },
          { split: 'held_out', before: '71.4%', after: '78.0%', delta: '+6.6pp', mrr: '0.72 -> 0.78', resurrection: '0.0%', tokens: '420 -> 425' },
        ],
        diffLines: [
          '  const bm25 = scoreTokens(q, d);',
          '+ const boost = shortQ(q) ? bigram(q, d) * 0.28 : 0;',
          '+ const combined = bm25 + boost;',
        ],
      },
      {
        id: 'exp-198',
        module: 'slice06 4-dim ablation',
        status: 'recorded',
        baselineHash: '91c2f74b10',
        time: 'Yesterday 20:10',
        hypothesis:
          'Verify personalization non-resurrection, cross-task transfer, metacognitive calibration, and style stability baselines.',
        splits: [
          { split: 'personalization', before: '74.0%', after: '79.1%', delta: '+5.1pp', mrr: '0.75 -> 0.80', resurrection: '0.0%', tokens: '384 -> 380' },
          { split: 'metacognition', before: '88.0%', after: '91.5%', delta: '+3.5pp', mrr: '—', resurrection: '0.0%', tokens: '310 -> 306' },
        ],
      },
    ];

    const starters: StarterPrompt[] = [
      {
        id: 'st-1',
        kind: 'space',
        title: 'Plan this week around voice sync',
        meta: 'Voice Capture space',
        prompt: 'Help me map out the remaining Watch offline sync tasks for this week.',
      },
      {
        id: 'st-2',
        kind: 'approval',
        title: 'Review memory.ts replay results',
        meta: 'Held-out +6.6pp pending',
        prompt: 'Walk me through the held_out trade-offs of the memory.ts 2-gram patch.',
      },
      {
        id: 'st-3',
        kind: 'reading',
        title: 'Refine evening reflection tone',
        meta: 'Drafted in STYLE.md',
        prompt: 'Show me how the simplified evening check-in will feel in practice.',
      },
      {
        id: 'st-4',
        kind: 'branch',
        title: 'Start a clean exploratory side chat',
        meta: 'Isolated from main memory',
        prompt: 'Let us brainstorm a lightweight local audio chunk format without changing our main plan.',
      },
    ];

    return { threads, branches, pulse, spaces, approvals, experiments, starters };
  }

  // Chinese default seed
  const threads: ThreadRecord[] = [
    {
      id: 'main',
      title: '日常对话',
      updatedAt: '10:12',
      turns: [
        {
          id: 'u1',
          role: 'user',
          time: '09:58',
          paragraphs: ['这周有两件事卡在一起，检索排序的回放和语音管线的离线队列，先动哪边更划算？'],
        },
        {
          id: 'a1',
          role: 'assistant',
          time: '09:59',
          paragraphs: [
            '先收掉**检索排序**，再看语音队列。',
            '`memory.ts` 这轮改动已经在隔离副本里跑完三组切分，只差你核对中文短查询的边界样本，半小时内就能有结论；而语音离线队列涉及 Watch 重连后的分片顺序，更适合留出一整块不被打断的下午。',
          ],
          artifacts: [
            {
              kind: 'space',
              targetId: 'sp-voice',
              title: '语音采集与离线同步',
              meta: '清单已完成 2 / 4 项',
              cta: '打开空间',
            },
          ],
        },
        {
          id: 'd1',
          role: 'distill',
          time: '10:03',
          paragraphs: [],
          distill: {
            branchId: 'br-weekend',
            topic: '周末时间块分配',
            spaceTitle: '语音采集与离线同步',
            summary:
              '周六上午整块处理 Watch 离线重连的分片顺序验证；周五晚间保持轻复盘，只留一句睡前确认。',
          },
        },
        {
          id: 'u2',
          role: 'user',
          time: '10:11',
          paragraphs: ['行，那就先看 memory.ts 的回放结果。晚上再决定要不要转正。'],
        },
        {
          id: 'a2',
          role: 'assistant',
          time: '10:12',
          paragraphs: [
            '记下了。这轮 `memory.ts` 在 `held_out` 上的召回率从 **71.4%** 提到 **78.0%**，旧错复生率维持 **0.0%**，平均上下文只增加 **5 tokens**。',
            '你可以直接在对话右侧展开补丁审阅，或者拉开短词边界样本的旁聊继续核对，不会打断主线上下文。',
          ],
          artifacts: [
            {
              kind: 'approval',
              targetId: 'apr-2',
              title: 'src/agent/memory.ts',
              meta: '召回提升 +6.6pp，已观察 18 / 48 小时',
              cta: '审阅补丁',
            },
            {
              kind: 'branch',
              targetId: 'br-edge',
              title: '核对短查询边界样本',
              meta: '进行中的旁聊，2 条记录',
              cta: '展开旁聊',
            },
          ],
        },
      ],
    },
    {
      id: 't-watch',
      title: 'Watch 分片重连思路',
      updatedAt: '昨天',
      turns: [
        {
          id: 'wu1',
          role: 'user',
          time: '昨天',
          paragraphs: ['隧道弱网恢复后，录音分片重传应该按设备时间戳排序，还是按单调递增序号？'],
        },
        {
          id: 'wa1',
          role: 'assistant',
          time: '昨天',
          paragraphs: [
            '主排序键建议用**会话内单调递增序号**，设备时间戳只作为展示元信息保留。',
            '手表在休眠唤醒之间偶尔会出现轻微时钟漂移，单调序号加上分片摘要校验可以保证乱序重传后依然无损拼接。',
          ],
        },
      ],
    },
    {
      id: 't-new',
      title: '新对话',
      updatedAt: '刚刚',
      turns: [],
    },
  ];

  const branches: SideBranch[] = [
    {
      id: 'br-edge',
      parentThreadId: 'main',
      anchorTurnId: 'a2',
      anchorExcerpt: '这轮 memory.ts 在 held_out 上的召回率从 71.4% 提到 78.0%，旧错复生率维持 0.0%...',
      topic: '核对短查询边界样本',
      status: 'active',
      turns: [
        {
          id: 'bu1',
          role: 'user',
          time: '10:14',
          paragraphs: ['两三个字的中文查询有没有把以前已经改掉的旧习惯召回来？'],
        },
        {
          id: 'ba1',
          role: 'assistant',
          time: '10:14',
          paragraphs: [
            '复查了全部 2 到 4 字中文短查询切片：2-gram 权重上调后有效命中多了 3 条，已标记 `revoked` 的旧记录在过滤层就被拦住了，复生率依然是 0。',
          ],
        },
      ],
    },
    {
      id: 'br-weekend',
      parentThreadId: 'main',
      topic: '周末时间块分配',
      status: 'distilled',
      spaceId: 'sp-voice',
      turns: [
        {
          id: 'bw1',
          role: 'user',
          time: '10:01',
          paragraphs: ['Watch 离线同步这段时间块放周末哪半天更合适？'],
        },
        {
          id: 'bw2',
          role: 'assistant',
          time: '10:02',
          paragraphs: ['周六上午 09:30 到 12:00 有一整段不被打断的窗口，已把安排沉淀进「语音采集与离线同步」空间。'],
        },
      ],
    },
  ];

  const pulse: PulseItem[] = [
    {
      id: 'm1',
      day: '今天',
      time: '09:20',
      kind: 'reading',
      kindLabel: '阅读发现',
      title: '关于睡前单点回忆与长期记忆巩固的一篇短文',
      body: '翻到一篇讨论情景记忆压缩的笔记：比起睡前回答一长串复盘清单，只回想当天最值得留下的一件事，反而能减少回忆干扰、让次日提取更稳定。我已经起草了一条节奏微调提案放在待确认里。',
      reaction: 'more',
      linkedApprovalId: 'apr-1',
    },
    {
      id: 'm2',
      day: '昨天',
      time: '21:15',
      kind: 'organize',
      kindLabel: '自动整理',
      title: '把本周零散提到的几条离线同步问题归了类',
      body: '顺手把周二到昨晚聊天里提过的 Watch 录音断网重连细节收进了「语音采集与离线同步」空间，标出了最容易复现的两个边界场景。',
      linkedSpaceId: 'sp-voice',
    },
    {
      id: 'm3',
      day: '周三',
      time: '16:08',
      kind: 'quiet',
      kindLabel: '静默巡检',
      title: '午后两次例行巡检没有需要打断你的新变动',
      body: '按约定保持安静。',
    },
  ];

  const spaces: SpaceRecord[] = [
    {
      id: 'sp-voice',
      owner: 'user',
      title: '语音采集与离线同步',
      subtitle: 'Apple Watch 本地缓存、弱网分片续传与时间轴对齐',
      repoLabel: 'personal-agent/watch-sync',
      accessLabel: '可读写',
      brief:
        '目标：保证通勤电梯和地铁弱网下录音不丢帧、不重复转写。\n\n当前重点：先锁定会话内单调分片序号，再复测后台 URLSession 重传。',
      checklist: [
        { id: 'c1', text: '定义会话级单调分片序号结构', done: true },
        { id: 'c2', text: '验证重叠重传分片的幂等去重', done: true },
        { id: 'c3', text: '跑一次 20 分钟地铁弱网断连回放', done: false },
        { id: 'c4', text: '记录连续本地缓存的电量消耗基线', done: false },
      ],
      docs: [
        {
          id: 'doc-1',
          title: '断网重连状态机草稿',
          version: 'v2',
          summary: '退避策略与分片摘要校验流程',
          content:
            '状态流转: IDLE -> BUFFERING -> FLUSHING -> ACKED\n退避梯度: 2s / 5s / 15s\n主键: (session_id, seq_no) + SHA-256 分片摘要',
        },
        {
          id: 'doc-2',
          title: '周末时间块分配',
          version: 'v1',
          summary: '从平行旁聊沉淀的讨论结论',
          content: '周六 09:30–12:00 整块验证 Watch 离线分片顺序，周五晚间保持轻节奏。',
        },
      ],
    },
    {
      id: 'sp-reading',
      owner: 'user',
      title: '长期记忆与阅读摘录',
      subtitle: '情景记忆压缩、检索评测与个人复盘节奏',
      brief: '收集那些能提升长期回忆质量、但不会把日常对话变成填表任务的轻量机制。',
      checklist: [
        { id: 'r1', text: '试行一周睡前单句轻复盘', done: false },
        { id: 'r2', text: '对照 30 天归档检验中文 2-gram 权重', done: true },
      ],
      docs: [
        {
          id: 'doc-3',
          title: '睡前单点回忆摘记',
          version: 'v1',
          summary: '为何单个高信号锚点优于长复盘清单',
          content: '把睡前询问收敛成一个开放锚点能明显降低阻力，并提高次日摘要信噪比。',
        },
      ],
    },
    {
      id: 'sp-agent-mem',
      owner: 'agent',
      title: '记忆检索自维护',
      subtitle: '助手在隔离副本中维护的回放记录与评测约束',
      repoLabel: 'personal-agent/assistant',
      accessLabel: '隔离副本',
      brief: '所有检索排序调整均先在隔离副本跑通 dev、frozen_regression 和 held_out 三组切片，通过后再提交到待确认。',
      checklist: [
        { id: 'a1', text: '确认已撤销事实复生率保持 0.0%', done: true },
        { id: 'a2', text: '跟踪 memory.ts 48 小时试运行稳定性', done: false },
      ],
      docs: [],
    },
  ];

  const approvals: ApprovalRecord[] = [
    {
      id: 'apr-1',
      kind: 'style',
      kindLabel: '认知档案',
      targetFile: 'STYLE.md',
      title: '将晚间复盘精简为单一问题',
      summary: '把原先三个并列的晚间询问合并为一句更轻的提醒，减少睡前打扰感。',
      time: '今天 09:24',
      hash: '9e2c4b8f1a7740c91e3a812d0f4e11ab92014c8f',
      status: 'pending',
      metrics: [
        { label: '来源', value: '今早阅读发现' },
        { label: '影响范围', value: '22:00 后对话开场' },
        { label: '回滚保障', value: '自动保留本地快照' },
      ],
      diffLang: 'markdown',
      diffLines: [
        '- 晚间问候依次确认：今日完成项、情绪评分、明日三件事。',
        '+ 晚间若开启复盘，仅轻声询问一句「今天哪件事值得留下来」，不追问清单。',
      ],
    },
    {
      id: 'apr-2',
      kind: 'code',
      kindLabel: '源码试运行',
      targetFile: 'src/agent/memory.ts',
      title: '中文短查询 2-gram 排序权重调整',
      summary: '已在隔离副本完成三组切分回放；目前处于 48 小时观察期第 18 小时，核对无误后可提前转正。',
      time: '今天 09:44',
      hash: '4b7d10e98c31a5f2b0947d112a6c8e0f5392a14c',
      status: 'pending',
      trialHours: { current: 18, total: 48 },
      metrics: [
        { label: 'held_out 召回', value: '+6.6pp', accent: true },
        { label: '旧错复生率', value: '0.0%' },
        { label: '上下文开销', value: '+5 tokens' },
      ],
      diffLang: 'typescript',
      diffLines: [
        '  const bm25 = scoreTokens(q, d);',
        '+ const boost = shortQ(q) ? bigram(q, d) * 0.28 : 0;',
        '+ const combined = bm25 + boost;',
      ],
    },
  ];

  const experiments: ExperimentRecord[] = [
    {
      id: 'exp-204',
      module: 'src/agent/memory.ts',
      status: 'live_trial',
      baselineHash: 'a4e91c0f82',
      time: '今天 09:42',
      hypothesis: '对 3 字以内中文查询增加轻量 2-gram 权重，提升短词回忆精度同时不引入旧错复生。',
      trialHours: { current: 18, total: 48 },
      splits: [
        { split: 'dev', before: '73.2%', after: '80.5%', delta: '+7.3pp', mrr: '0.76 -> 0.82', resurrection: '0.0%', tokens: '412 -> 418' },
        { split: 'frozen_regression', before: '76.0%', after: '78.4%', delta: '+2.4pp', mrr: '0.79 -> 0.81', resurrection: '0.0%', tokens: '398 -> 401' },
        { split: 'held_out', before: '71.4%', after: '78.0%', delta: '+6.6pp', mrr: '0.72 -> 0.78', resurrection: '0.0%', tokens: '420 -> 425' },
      ],
      diffLines: [
        '  const bm25 = scoreTokens(q, d);',
        '+ const boost = shortQ(q) ? bigram(q, d) * 0.28 : 0;',
        '+ const combined = bm25 + boost;',
      ],
    },
    {
      id: 'exp-198',
      module: 'slice06 四维消融抽检',
      status: 'recorded',
      baselineHash: '91c2f74b10',
      time: '昨天 20:10',
      hypothesis: '核验个性化防复生、跨任务迁移、元认知诚实度与风格稳定性基线。',
      splits: [
        { split: 'personalization', before: '74.0%', after: '79.1%', delta: '+5.1pp', mrr: '0.75 -> 0.80', resurrection: '0.0%', tokens: '384 -> 380' },
        { split: 'metacognition', before: '88.0%', after: '91.5%', delta: '+3.5pp', mrr: '—', resurrection: '0.0%', tokens: '310 -> 306' },
      ],
    },
  ];

  const starters: StarterPrompt[] = [
    {
      id: 'st-1',
      kind: 'space',
      title: '梳理本周语音离线同步排期',
      meta: '关联「语音采集与离线同步」空间',
      prompt: '帮我梳理一下本周 Watch 离线同步剩下的两项清单应该怎么拆。',
    },
    {
      id: 'st-2',
      kind: 'approval',
      title: '核对 memory.ts 回放取舍',
      meta: 'held_out +6.6pp 待确认',
      prompt: '带我看一下 memory.ts 这次 2-gram 改动的收益和边界风险。',
    },
    {
      id: 'st-3',
      kind: 'reading',
      title: '调整晚间复盘的提醒语气',
      meta: 'STYLE.md 草案已就绪',
      prompt: '给我演示一下精简成单句后的晚间复盘大概会怎么开场。',
    },
    {
      id: 'st-4',
      kind: 'branch',
      title: '拉一条隔离旁聊讨论新想法',
      meta: '不写入主线上下文',
      prompt: '我们单独聊聊本地音频分片格式，先不影响当前主线排期。',
    },
  ];

  return { threads, branches, pulse, spaces, approvals, experiments, starters };
}
