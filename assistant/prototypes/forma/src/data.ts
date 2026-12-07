import type { ChatToolCallItem } from '@astryxdesign/core/Chat';

export type AccentId = 'slate' | 'mauve' | 'iris' | 'clay' | 'amber' | 'ink';
export type ColorMode = 'light' | 'dark' | 'system';

export interface AccentOption {
  id: AccentId;
  label: string;
  swatch: string;
}

export const ACCENT_OPTIONS: AccentOption[] = [
  { id: 'slate', label: '雾蓝', swatch: 'light-dark(#4f6b88, #8aa7c6)' },
  { id: 'mauve', label: '灰藕', swatch: 'light-dark(#926a74, #c79da7)' },
  { id: 'iris', label: '烟紫', swatch: 'light-dark(#6d668c, #a79fc8)' },
  { id: 'clay', label: '浅赭', swatch: 'light-dark(#986d5a, #c99e8b)' },
  { id: 'amber', label: '暮金', swatch: 'light-dark(#92754f, #c6a881)' },
  { id: 'ink', label: '素墨', swatch: 'light-dark(#1f1f1d, #d0d0ca)' },
];

export interface MockMessage {
  id: string;
  role: 'user' | 'assistant' | 'system_distill';
  content: string;
  createdAt: string;
  streaming?: boolean;
  toolCalls?: {
    label: string;
    items: ChatToolCallItem[];
  };
  distillMeta?: {
    branchId: string;
    topic: string;
    spaceTitle?: string;
    toMemory?: boolean;
  };
}

export interface MockThread {
  id: string;
  title: string;
  updatedAt: string;
  messages: MockMessage[];
}

export interface MockBranch {
  id: string;
  parentThreadId: string;
  anchorMessageId?: string;
  anchorExcerpt?: string;
  topic: string;
  status: 'active' | 'distilled';
  spaceId?: string;
  messages: MockMessage[];
}

export interface MockMoment {
  id: string;
  category: string;
  title: string;
  content: string;
  createdAt: string;
  dayLabel: string;
  originCount: number;
  reaction?: 'resonated' | 'interesting' | 'noted';
}

export interface MockSpace {
  id: string;
  owner: 'user' | 'agent';
  title: string;
  subtitle: string;
  repoPath?: string;
  accessMode?: 'read_write' | 'read_only';
  brief: string;
  checklist: Array<{ id: string; text: string; done: boolean }>;
  artifacts: Array<{ id: string; title: string; version: number; content: string }>;
}

export interface MockWorkItem {
  id: string;
  spaceId: string;
  title: string;
  profile: 'coding' | 'general';
  status: 'running' | 'completed' | 'paused';
  model: string;
  updatedAt: string;
  trace: Array<{ id: string; role: string; time: string; content: string }>;
}

export interface MockApproval {
  id: string;
  kind: 'identity' | 'experiment' | 'command';
  kindLabel: string;
  title: string;
  summary: string;
  createdAt: string;
  hash: string;
  diff?: string;
  status: 'pending' | 'approved' | 'rejected';
}

export interface MockExperiment {
  id: string;
  kind: 'code' | 'ablation';
  module: string;
  hypothesis: string;
  verdict: 'improved' | 'no_gain' | 'inconclusive';
  decision: 'live_trial' | 'promoted' | 'recorded';
  createdAt: string;
  baselineHash: string;
  splits?: Array<{
    split: string;
    recallBefore: string;
    recallAfter: string;
    delta: string;
    mrr: string;
    resurrection: string;
    tokens: string;
  }>;
  diff?: string;
}

export const INITIAL_THREADS: MockThread[] = [
  {
    id: 'main',
    title: '日常对话',
    updatedAt: '今天 10:12',
    messages: [
      {
        id: 'm1',
        role: 'user',
        content: '这周有两件事卡在一起，检索排序的回放和语音管线的离线队列，先动哪边更划算？',
        createdAt: '09:54',
      },
      {
        id: 'm2',
        role: 'assistant',
        createdAt: '09:55',
        toolCalls: {
          label: '已参考 2 份过往记录 · 0.3s',
          items: [
            {
              key: 't1',
              name: 'memory.search',
              status: 'complete',
              target: '本周排期与语音同步问题',
              duration: '140ms',
            },
            {
              key: 't2',
              name: 'space.inspect',
              status: 'complete',
              target: '中文记忆检索与防复生',
              duration: '160ms',
            },
          ],
        },
        content:
          '先收掉**检索排序**，再看语音队列。\n\n原因很简单：`memory.ts` 这轮改动已经在隔离副本里跑完了三组切分，只差你核对一下中文短查询的边界样本，半小时内就能给出明确结论；而语音离线队列牵扯到 Watch 端重连后的分片顺序，更适合留出一整块不被打断的下午来处理。\n\n需要的话，我可以把这两步拆进对应空间的清单里。',
      },
      {
        id: 'm3',
        role: 'system_distill',
        createdAt: '10:03',
        content: '周六下午专心处理 Watch 离线重连的分片去重逻辑，上午先把 memory.ts 的 2-gram 权重改动收口。',
        distillMeta: {
          branchId: 'br-1',
          topic: '周末时间块分配',
          spaceTitle: '语音采集与离线同步',
          toMemory: true,
        },
      },
      {
        id: 'm4',
        role: 'user',
        content: '行，那就先看 memory.ts 的回放结果。晚上再决定要不要转正。',
        createdAt: '10:11',
      },
      {
        id: 'm5',
        role: 'assistant',
        createdAt: '10:12',
        content:
          '好，记下了。这轮 `memory.ts` 在隔离副本里已经跑完三组切分：`held_out` 召回率从 **71.4%** 提到 **78.0%**，旧错复生率维持在 **0.0%**，平均上下文 token 只增加了 5 个。\n\n补丁摘要已经放进「待确认」了。如果想针对短词边界用例单独细看，可以直接从这条消息拉出支线聊，不会打乱主线。',
      },
    ],
  },
  {
    id: 't-audio',
    title: 'Watch 分片重连思路',
    updatedAt: '昨天',
    messages: [
      {
        id: 'd1',
        role: 'user',
        content: '通勤进了地铁没信号，Watch 录的三段音频回来以后会不会重复上传？',
        createdAt: '昨天 21:40',
      },
      {
        id: 'd2',
        role: 'assistant',
        createdAt: '昨天 21:41',
        content:
          '不会覆盖，但要防重复入库。目前 `OutboxStore.swift` 用的是本地切片 UUID 做幂等键，只要 Mac 端 `ingest/handler.py` 在写盘前先查一遍 `chunk_id`，地铁恢复信号后重试多次也只会落盘一份。',
      },
    ],
  },
  {
    id: 't-new',
    title: '新对话',
    updatedAt: '刚刚',
    messages: [],
  },
];

export const INITIAL_BRANCHES: MockBranch[] = [
  {
    id: 'br-1',
    parentThreadId: 'main',
    anchorMessageId: 'm2',
    anchorExcerpt: '先收掉检索排序，再看语音队列。原因很简单：memory.ts 这轮改动已经在隔离副本里跑完了…',
    topic: '周末时间块分配',
    status: 'distilled',
    spaceId: 'sp-1',
    messages: [
      {
        id: 'b1',
        role: 'user',
        content: '周六下午大概有两个半小时整块时间，够把分片去重测通吗？',
        createdAt: '09:58',
      },
      {
        id: 'b2',
        role: 'assistant',
        createdAt: '09:59',
        content:
          '够的。重点只需要补两条集成测试：断网重发同一 `chunk_id` 不重复写 SQLite，以及乱序到达时时间轴仍按录制起始时间戳对齐。',
      },
    ],
  },
  {
    id: 'br-2',
    parentThreadId: 'main',
    anchorMessageId: 'm5',
    anchorExcerpt: '这轮 memory.ts 在隔离副本里已经跑完三组切分：held_out 召回率从 71.4% 提到 78.0%…',
    topic: '核对短查询边界样本',
    status: 'active',
    spaceId: 'sp-2',
    messages: [
      {
        id: 'b3',
        role: 'user',
        content: '两三个字的中文查询有没有把以前已经改掉的旧习惯召回来？',
        createdAt: '10:13',
      },
      {
        id: 'b4',
        role: 'assistant',
        createdAt: '10:14',
        content:
          '复查了 2–4 字的中文短查询切片：2-gram 权重上调后，有效命中多了 3 条，已标记 `revoked` 的旧记录在过滤层就被拦掉了，复生率依然是 0。',
      },
    ],
  },
];

export const INITIAL_MOMENTS: MockMoment[] = [
  {
    id: 'mo-1',
    category: '阅读',
    title: '关于睡前单点回忆与长期记忆巩固的一篇短文',
    content:
      '翻到一篇讨论情景记忆压缩的笔记：比起睡前回答一长串复盘清单，只回想**当天最值得留下的一件事**，反而能减少回忆干扰、让次日提取更稳定。\n\n我已经起草了一条节奏调整提案放在「待确认」里，如果你认可，以后晚间就只留这一句。',
    createdAt: '09:20',
    dayLabel: '今天',
    originCount: 2,
    reaction: 'resonated',
  },
  {
    id: 'mo-2',
    category: '整理',
    title: '把本周零散提到的几条离线同步问题归了类',
    content:
      '顺手把周二到昨晚聊天里提过的 Watch 录音断网重连细节收进了「语音采集与离线同步」空间，标出了最容易复现的两个边界场景。',
    createdAt: '21:15',
    dayLabel: '昨天',
    originCount: 3,
  },
  {
    id: 'mo-3',
    category: '记录',
    title: '午后两次巡检没有新进展',
    content:
      '下午两次例行检查都没有需要打断你的变动，按约定保持安静。',
    createdAt: '16:08',
    dayLabel: '周三',
    originCount: 1,
  },
];

export const INITIAL_SPACES: MockSpace[] = [
  {
    id: 'sp-1',
    owner: 'user',
    title: '语音采集与离线同步',
    subtitle: 'Watch 分段录音、弱网 Outbox 队列与时间轴对齐',
    repoPath: '/Users/lelele/Documents/01_Projects/personal-agent/pipeline',
    accessMode: 'read_write',
    brief:
      '目标：在脱离局域网的通勤或弱网环境下，保证 Apple Watch 分段音频 100% 不丢、不重复入库，且原始环境声完整归档在本地 Mac。\n\n当前卡点主要在地铁恢复信号后的并发重传幂等校验。',
    checklist: [
      { id: 'c1', text: '确认 OutboxStore 分片 UUID 持久化逻辑', done: true },
      { id: 'c2', text: '核对 ingest 端 chunk_id 幂等去重索引', done: true },
      { id: 'c3', text: '补充乱序分片到达时的时间轴重排单测', done: false },
      { id: 'c4', text: '实测 4G 弱网下 R2 中转阅后即焚清理耗时', done: false },
    ],
    artifacts: [
      {
        id: 'a1',
        title: '分片幂等校验约定',
        version: 2,
        content:
          'key:     chunk_id (UUIDv7, generated on Watch)\nstorage: data/raw/YYYY-MM-DD/{chunk_id}.m4a\npolicy:  append-only, duplicate chunk_id returns 200 idempotent',
      },
    ],
  },
  {
    id: 'sp-2',
    owner: 'user',
    title: '中文记忆检索与防复生',
    subtitle: 'memory.ts 混合排序与回放评估',
    repoPath: '/Users/lelele/Documents/01_Projects/personal-agent/assistant/src/agent',
    accessMode: 'read_write',
    brief:
      '在不增加上下文 token 预算的前提下，提升中文短查询的 Top-K 召回率，同时将已撤回事实的复生率严格压在 0%。',
    checklist: [
      { id: 'c5', text: '补充中文 2-gram 切分回放基准集', done: true },
      { id: 'c6', text: '隔离副本验证 held_out 切分无退化', done: true },
      { id: 'c7', text: '观察 48 小时运行表现后决定是否转正', done: false },
    ],
    artifacts: [],
  },
  {
    id: 'sp-3',
    owner: 'agent',
    title: '主动开口与静默边界观察',
    subtitle: '统计哪些提醒真正有帮助、哪些应该省略',
    brief:
      '持续记录每日自主唤醒的反馈信号。原则：只在产生真实外部线索、研究推进或明确约定跟进时发声，减少无意义打扰。',
    checklist: [
      { id: 'c8', text: '复盘近两周动态条目的反馈分布', done: true },
      { id: 'c9', text: '将晚间复盘精简为单句提问', done: false },
    ],
    artifacts: [],
  },
];

export const INITIAL_WORKS: MockWorkItem[] = [
  {
    id: 'wk-1',
    spaceId: 'sp-2',
    title: 'memory.ts 中文 2-gram 召回验证',
    profile: 'coding',
    status: 'completed',
    model: 'worker · reasoning',
    updatedAt: '今天 09:42',
    trace: [
      {
        id: 'wt1',
        role: 'system',
        time: '09:38',
        content: '已在 macOS Seatbelt 沙箱副本中检出基线快照 a4e91c0f，开启隔离验证。',
      },
      {
        id: 'wt2',
        role: 'worker',
        time: '09:42',
        content:
          '已完成 dev / frozen_regression / held_out 三组回放测试。总计修改 12 行，单测 42/42 通过，候选补丁已归档至待确认。',
      },
    ],
  },
  {
    id: 'wk-2',
    spaceId: 'sp-1',
    title: '梳理 Outbox 断网重传边界用例',
    profile: 'general',
    status: 'running',
    model: 'companion · default',
    updatedAt: '今天 10:06',
    trace: [
      {
        id: 'wt3',
        role: 'worker',
        time: '10:06',
        content:
          '正在核对 OutboxStore.swift 与 pipeline/ingest/handler.py 在弱网超时重试时的状态机迁移。',
      },
    ],
  },
];

export const INITIAL_APPROVALS: MockApproval[] = [
  {
    id: 'apr-1',
    kind: 'identity',
    kindLabel: '认知档案 · STYLE.md',
    title: '将晚间复盘精简为单一问题',
    summary: '把原先三个并列的晚间询问合并为一句更轻的提醒，减少睡前打扰感。写入后自动保留上一版快照，随时可退回。',
    createdAt: '今天 09:24',
    hash: '9e2c4b8f1a77d0134c8a6209f11b',
    diff: `- 晚间问候依次确认：今日完成项、情绪评分、明日三件事。
+ 晚间若开启复盘，仅轻声询问一句「今天哪件事值得留下来」，不追问清单。`,
    status: 'pending',
  },
  {
    id: 'apr-2',
    kind: 'experiment',
    kindLabel: '源码试运行 · memory.ts',
    title: '中文短查询 2-gram 排序权重调整',
    summary: '在隔离副本完成三组切分回放：held_out 召回率提升 6.6%，旧错复生率保持 0%，平均上下文 token 基本持平。',
    createdAt: '今天 09:44',
    hash: '4b7d10e98c31a5f42290e1d7a83c',
    diff: `- const bm25 = scoreTokens(queryTokens, doc.tokens);
+ const bm25 = scoreTokens(queryTokens, doc.tokens);
+ const boost = isShort(q) ? bigramScore(q, doc) * 0.28 : 0;
+ const combined = bm25 + boost;`,
    status: 'pending',
  },
];

export const INITIAL_EXPERIMENTS: MockExperiment[] = [
  {
    id: 'exp-204',
    kind: 'code',
    module: 'src/agent/memory.ts',
    hypothesis: '对 3 字以内中文查询增加轻量 2-gram 权重，提升短词回忆精度同时不引入旧错复生。',
    verdict: 'improved',
    decision: 'live_trial',
    createdAt: '今天 09:42',
    baselineHash: 'a4e91c0f82',
    splits: [
      {
        split: 'dev',
        recallBefore: '73.2%',
        recallAfter: '80.5%',
        delta: '+7.3%',
        mrr: '0.76 → 0.82',
        resurrection: '0.0%',
        tokens: '412 → 418',
      },
      {
        split: 'frozen_regression',
        recallBefore: '76.0%',
        recallAfter: '78.4%',
        delta: '+2.4%',
        mrr: '0.79 → 0.81',
        resurrection: '0.0%',
        tokens: '398 → 401',
      },
      {
        split: 'held_out',
        recallBefore: '71.4%',
        recallAfter: '78.0%',
        delta: '+6.6%',
        mrr: '0.72 → 0.78',
        resurrection: '0.0%',
        tokens: '420 → 425',
      },
    ],
    diff: `- const bm25 = scoreTokens(queryTokens, doc.tokens);
+ const bm25 = scoreTokens(queryTokens, doc.tokens);
+ const boost = isShort(q) ? bigramScore(q, doc) * 0.28 : 0;
+ const combined = bm25 + boost;`,
  },
  {
    id: 'exp-198',
    kind: 'ablation',
    module: 'slice06 · 四维消融抽检',
    hypothesis: '核验个性化防复生、跨任务迁移、元认知诚实度与风格稳定性基线。',
    verdict: 'improved',
    decision: 'recorded',
    createdAt: '昨天 20:10',
    baselineHash: '91c2f74b10',
    splits: [
      {
        split: 'personalization',
        recallBefore: '74.0%',
        recallAfter: '79.1%',
        delta: '+5.1%',
        mrr: '0.75 → 0.80',
        resurrection: '0.0%',
        tokens: '384 → 380',
      },
      {
        split: 'metacognition',
        recallBefore: '88.0%',
        recallAfter: '91.5%',
        delta: '+3.5%',
        mrr: '—',
        resurrection: '0.0%',
        tokens: '310 → 306',
      },
    ],
  },
];

export const MOCK_TRACES = [
  { id: 'tr1', slot: 'companion', model: 'gpt-5.4', latency: '640ms', cost: '$0.00214', tokens: 'in 1,840 (cached 1,520) · out 218', time: '10:12' },
  { id: 'tr2', slot: 'worker', model: 'claude-sonnet', latency: '1,180ms', cost: '$0.00480', tokens: 'in 3,210 (cached 2,800) · out 412', time: '09:42' },
  { id: 'tr3', slot: 'utility', model: 'gemini-flash', latency: '290ms', cost: '$0.00018', tokens: 'in 620 (cached 510) · out 74', time: '09:20' },
];

export function timeGreeting(): string {
  const h = new Date().getHours();
  if (h < 6) return '夜深了';
  if (h < 12) return '早安';
  if (h < 18) return '午后好';
  return '晚上好';
}

export function generateDemoReply(prompt: string): string {
  const clean = prompt.trim();
  return `收到，我按「${clean.slice(0, 32)}${clean.length > 32 ? '…' : ''}」先理出第一步。\n\n如果你打算针对其中某一块展开细聊，直接从这句话下面点 **拉出支线** 就行，聊完可以把结论收成一条安静的记录回到这里。`;
}
