import type {
  DocKind,
} from './components/DiaDocStack';
import type {
  AccentId,
  MockApproval,
  MockBranch,
  MockExperiment,
  MockMoment,
  MockSpace,
  MockThread,
} from './data';
import type { TempoMode } from './components/FamilyModePill';

export type Locale = 'zh' | 'en';

export const ACCENT_LABELS: Record<Locale, Record<AccentId, string>> = {
  zh: {
    slate: '雾蓝',
    mauve: '灰藕',
    iris: '烟紫',
    clay: '浅赭',
    amber: '暮金',
    ink: '素墨',
  },
  en: {
    slate: 'Mist',
    mauve: 'Mauve',
    iris: 'Iris',
    clay: 'Clay',
    amber: 'Amber',
    ink: 'Ink',
  },
};

export const TEMPO_COPY: Record<
  Locale,
  Record<TempoMode, { label: string; sub: string; title: string; desc: string }>
> = {
  zh: {
    guarded: {
      label: '审慎',
      sub: '变更前先问',
      title: '审慎模式',
      desc: '所有文档写入、空间归档与代码试运行前都会先征询你的同意。',
    },
    balanced: {
      label: '均衡',
      sub: '默认节奏',
      title: '均衡模式',
      desc: '常规记忆整理与动态巡检静默进行，仅关键档案与代码变更停留在待确认。',
    },
    research: {
      label: '探索',
      sub: '后台试运行',
      title: '探索模式',
      desc: '允许在隔离副本中自主跑完基准回放并整理结论，有明确收益再提醒你。',
    },
  },
  en: {
    guarded: {
      label: 'Careful',
      sub: 'Ask first',
      title: 'Careful Mode',
      desc: 'Always asks before writing notes, filing to Spaces, or running code trials.',
    },
    balanced: {
      label: 'Balanced',
      sub: 'Default pace',
      title: 'Balanced Mode',
      desc: 'Routine memory cleanup stays quiet; only profile and code changes pause in Inbox.',
    },
    research: {
      label: 'Explore',
      sub: 'Autonomous',
      title: 'Explore Mode',
      desc: 'Runs isolated benchmark replays on its own and surfaces only verified gains.',
    },
  },
};

export interface UiStrings {
  brand: string;
  nav: {
    chat: string;
    moments: string;
    spaces: string;
    inbox: string;
    lab: string;
  };
  rail: {
    recent: string;
    settings: string;
    newChat: string;
    collapse: string;
    expand: string;
    toLight: string;
    toDark: string;
    accentTitle: string;
    accentLabel: string;
    switchLang: string;
  };
  chat: {
    placeholder: string;
    sideChat: string;
    newSideChat: string;
    startSideChat: string;
    sideTopicPlaceholder: string;
    start: string;
    cancel: string;
    searchTip: string;
    branchTip: string;
    copy: string;
    copied: string;
    pullSide: string;
    sideLinked: string;
    expandRef: string;
    collapseRef: string;
    distilledTag: string;
    openSide: string;
    distilledBadge: string;
    distill: string;
    collapse: string;
    closeSide: string;
    distillHeading: string;
    distillPlaceholder: string;
    noSpace: string;
    saveMemory: string;
    confirmDistill: string;
    sidePlaceholderActive: string;
    sidePlaceholderDone: string;
    defaultBranchTopic: string;
    sideWelcome: (topic: string) => string;
    sideReply: (prompt: string) => string;
  };
  moments: {
    title: string;
    tabs: { all: string; reading: string; organize: string; note: string };
    checkNow: string;
    checking: string;
    empty: string;
    reactions: { more: string; noted: string };
    pullSide: string;
    saveToSpace: string;
    initialLastCheck: string;
    checkedNote: (time: string) => string;
    checkedToast: string;
  };
  spaces: {
    title: string;
    subtitle: string;
    tabs: { user: string; agent: string };
    newSpace: string;
    readWrite: string;
    readOnly: string;
    clickEditBrief: string;
    saveBrief: string;
    cancel: string;
    checklistTitle: string;
    completedOf: (done: number, total: number) => string;
    addTaskPlaceholder: string;
    add: string;
    artifactsTitle: string;
    noArtifacts: string;
    dialogTitle: string;
    nameLabel: string;
    namePlaceholder: string;
    subLabel: string;
    subPlaceholder: string;
    briefLabel: string;
    briefPlaceholder: string;
    create: string;
    defaultSub: string;
    defaultBrief: string;
    firstTask: string;
  };
  inbox: {
    title: string;
    subtitle: string;
    pendingBadge: (n: number) => string;
    emptyTitle: string;
    emptySub: string;
    checksum: string;
    snapshotHint: string;
    notNow: string;
    approveRollout: string;
    approveWrite: string;
    settledCount: (n: number) => string;
    approved: string;
    deferred: string;
    undo: string;
  };
  lab: {
    title: string;
    subtitle: string;
    tabs: { ledger: string; traces: string };
    ablation: string;
    runExperiment: string;
    running: string;
    metrics: {
      recall: string;
      vsBaseline: string;
      resurrection: string;
      zeroLeak: string;
      avgContext: string;
      tokensPerQuery: string;
      todayCost: string;
      cacheHit: string;
    };
    decisions: { live_trial: string; promoted: string; recorded: string };
    baseline: string;
    cols: {
      split: string;
      before: string;
      after: string;
      delta: string;
      mrr: string;
      resurrection: string;
      tokens: string;
    };
    viewDiff: string;
    hideDiff: string;
    trialHint: string;
    goInbox: string;
    rollback: string;
    promote: string;
    tracesTitle: string;
    traceCols: {
      slot: string;
      model: string;
      latency: string;
      tokens: string;
      cost: string;
      time: string;
    };
  };
  settings: {
    title: string;
    tempoKicker: string;
    accent: string;
    appearance: string;
    light: string;
    dark: string;
    system: string;
    language: string;
    preferences: string;
    quietBgTitle: string;
    quietBgDesc: string;
    trialTitle: string;
    trialDesc: string;
  };
  dialogs: {
    newThreadTitle: string;
    topicLabel: string;
    topicPlaceholder: string;
    defaultNewThread: string;
    commandLabel: string;
    commandEmpty: string;
  };
  toasts: {
    tempoSwitched: (title: string) => string;
    distilledMain: string;
    distilledWithSpace: (space: string) => string;
    branchFromMoment: string;
    savedToSpace: (space: string) => string;
    briefUpdated: string;
    spaceCreated: (title: string) => string;
    approved: string;
    deferred: string;
    undone: string;
    ablationDone: string;
    experimentDone: string;
    promoted: string;
    rolledBack: string;
  };
  commands: {
    goChat: string;
    goChatHint: string;
    goMoments: string;
    goMomentsHint: string;
    goSpaces: string;
    goSpacesHint: string;
    goInbox: string;
    goInboxHint: (n: number) => string;
    goLab: string;
    goLabHint: string;
    newChat: string;
    newChatHint: string;
    toLight: string;
    toDark: string;
    appearanceHint: string;
    switchLang: string;
    threadPrefix: string;
  };
}

export const UI_STRINGS: Record<Locale, UiStrings> = {
  zh: {
    brand: '工作台',
    nav: { chat: '对话', moments: '动态', spaces: '空间', inbox: '待确认', lab: '实验室' },
    rail: {
      recent: '最近对话',
      settings: '设置',
      newChat: '新建对话',
      collapse: '收起侧栏 (⌘\\)',
      expand: '展开侧栏 (⌘\\)',
      toLight: '切换浅色',
      toDark: '切换深色',
      accentTitle: '切换点缀色',
      accentLabel: '点缀色',
      switchLang: '切换为 English',
    },
    chat: {
      placeholder: '说点什么…',
      sideChat: '临时旁聊',
      newSideChat: '新建旁聊',
      startSideChat: '拉出一条平行旁聊',
      sideTopicPlaceholder: '输入简短主题…',
      start: '开启',
      cancel: '取消',
      searchTip: '快速跳转 ⌘K',
      branchTip: '拉出平行旁聊',
      copy: '复制',
      copied: '已复制',
      pullSide: '拉出旁聊',
      sideLinked: '旁聊已锚定',
      expandRef: '点击展开关联记录',
      collapseRef: '点击收起引用片段',
      distilledTag: '旁聊沉淀',
      openSide: '打开旁聊',
      distilledBadge: '已沉淀',
      distill: '沉淀',
      collapse: '收起',
      closeSide: '关闭旁聊',
      distillHeading: '将这条旁聊的结论带回主线',
      distillPlaceholder: '写下要沉淀回主线的要点…',
      noSpace: '不关联空间',
      saveMemory: '记入长期记忆',
      confirmDistill: '确认沉淀',
      sidePlaceholderActive: '在旁聊里继续讨论，不打扰主线…',
      sidePlaceholderDone: '这条旁聊已沉淀为只读记录',
      defaultBranchTopic: '临时旁聊',
      sideWelcome: (topic) =>
        `已经围绕「${topic}」开了这条平行旁聊，在这里细拆不会污染主线上下文。聊完点右上角「沉淀」就能带回主线。`,
      sideReply: (prompt) =>
        `明白，顺着你提到的「${prompt.slice(0, 24)}」，我建议先定清最小边界，再把结论沉淀回主线，这样上下文最干净。`,
    },
    moments: {
      title: '动态',
      tabs: { all: '全部', reading: '阅读', organize: '整理', note: '记录' },
      checkNow: '巡检一次',
      checking: '巡检中…',
      empty: '这个分类下还没有新的动态。',
      reactions: { more: '多看这类', noted: '知道了' },
      pullSide: '拉出旁聊',
      saveToSpace: '收进空间',
      initialLastCheck: '静默巡检运行中 · 上次 09:40',
      checkedNote: (time) => `刚刚巡检 ${time} · 所有空间同步正常`,
      checkedToast: '巡检完成，目前没有需要打扰你的新变动',
    },
    spaces: {
      title: '空间',
      subtitle: '把长期事项、待办清单与关联文档安放在各自的位置',
      tabs: { user: '我的空间', agent: '自主课题' },
      newSpace: '新建空间',
      readWrite: '可读写',
      readOnly: '只读',
      clickEditBrief: '点击编辑说明',
      saveBrief: '保存说明',
      cancel: '取消',
      checklistTitle: '推进清单',
      completedOf: (done, total) => `已完成 ${done} / ${total}`,
      addTaskPlaceholder: '添加一条新待办，回车确认…',
      add: '添加',
      artifactsTitle: '关联文档与沉淀',
      noArtifacts: '还没有沉淀下来的文档。从动态或旁聊中收进来的笔记会以卡片堆叠的方式出现在这里。',
      dialogTitle: '新建空间',
      nameLabel: '空间名称',
      namePlaceholder: '例如：阅读笔记整理、秋季出行计划…',
      subLabel: '一句话副标题',
      subPlaceholder: '简短描述这个空间的关注点',
      briefLabel: '背景说明',
      briefPlaceholder: '后续可以随时点击修改',
      create: '创建空间',
      defaultSub: '长期整理与阶段记录',
      defaultBrief: '点击这里补充目标与背景说明。',
      firstTask: '梳理第一批关键资料',
    },
    inbox: {
      title: '待确认',
      subtitle: '只有涉及认知档案或代码变更时，才需要你的点头；其余日常项保持安静。',
      pendingBadge: (n) => `${n} 项待确认`,
      emptyTitle: '没有待处理的提案',
      emptySub: '有需要你确认的改动时，会安静地停在这里。',
      checksum: '校验摘要',
      snapshotHint: '批准后自动保留本地快照，随时可退回',
      notNow: '暂缓',
      approveRollout: '提前转正',
      approveWrite: '批准写入',
      settledCount: (n) => `已处理（${n}）`,
      approved: '已批准',
      deferred: '已搁置',
      undo: '撤销',
    },
    lab: {
      title: '实验室',
      subtitle: '隔离回放与推理账本',
      tabs: { ledger: '演化账本', traces: '推理留痕' },
      ablation: '抽检消融',
      runExperiment: '运行实验',
      running: '运行中…',
      metrics: {
        recall: '最新召回率',
        vsBaseline: 'vs 基线',
        resurrection: '旧错复生率',
        zeroLeak: '已撤回事实零回流',
        avgContext: '平均上下文',
        tokensPerQuery: 'tokens / 次检索',
        todayCost: '今日推理成本',
        cacheHit: '缓存命中率 84%',
      },
      decisions: { live_trial: '试运行', promoted: '已转正', recorded: '已记录' },
      baseline: '基线',
      cols: {
        split: '切分',
        before: '改前',
        after: '改后',
        delta: '变化',
        mrr: 'MRR',
        resurrection: '复生率',
        tokens: 'Token',
      },
      viewDiff: '查看补丁对比',
      hideDiff: '收起补丁对比',
      trialHint: '隔离试运行中 · 已观察 18h / 48h，统一在「待确认」中决定是否转正',
      goInbox: '前往待确认 →',
      rollback: '回滚基线',
      promote: '确认转正',
      tracesTitle: '近期模型调用记录',
      traceCols: {
        slot: '角色',
        model: '模型',
        latency: '耗时',
        tokens: 'Token 明细',
        cost: '估算费用',
        time: '时间',
      },
    },
    settings: {
      title: '设置',
      tempoKicker: '协作节奏',
      accent: '点缀色',
      appearance: '外观模式',
      light: '浅色',
      dark: '深色',
      system: '跟随系统',
      language: '界面语言',
      preferences: '运行偏好',
      quietBgTitle: '静默后台巡检',
      quietBgDesc: '无新进展时不发送通知提醒',
      trialTitle: '隔离副本试运行',
      trialDesc: '实验改动仅在副本回放，需确认后才转正',
    },
    dialogs: {
      newThreadTitle: '新建对话',
      topicLabel: '话题标题',
      topicPlaceholder: '留空则直接开始',
      defaultNewThread: '新对话',
      commandLabel: '快速跳转',
      commandEmpty: '没有匹配的对话或指令',
    },
    toasts: {
      tempoSwitched: (title) => `已切换为「${title}」`,
      distilledMain: '已将旁聊结论沉淀回主线',
      distilledWithSpace: (space) => `已沉淀回主线，并收进「${space}」`,
      branchFromMoment: '已围绕这条动态拉出平行旁聊',
      savedToSpace: (space) => `已收进「${space}」`,
      briefUpdated: '已更新空间说明',
      spaceCreated: (title) => `已创建空间「${title}」`,
      approved: '已批准并保存本地快照',
      deferred: '已搁置该提案',
      undone: '已撤回至待确认队列',
      ablationDone: '四维消融抽检完成',
      experimentDone: '隔离副本回放完成，已进入试运行',
      promoted: '已转正为稳定基线',
      rolledBack: '已回滚至原基线',
    },
    commands: {
      goChat: '前往：对话',
      goChatHint: '主线与旁聊',
      goMoments: '前往：动态',
      goMomentsHint: '自主巡检与阅读',
      goSpaces: '前往：空间',
      goSpacesHint: '长期事项与文档',
      goInbox: '前往：待确认',
      goInboxHint: (n) => `${n} 项待处理`,
      goLab: '前往：实验室',
      goLabHint: '回放账本',
      newChat: '开启新对话',
      newChatHint: '空态工作区',
      toLight: '切换为浅色模式',
      toDark: '切换为深色模式',
      appearanceHint: '浅色 / 深色',
      switchLang: '切换语言：English',
      threadPrefix: '对话：',
    },
  },
  en: {
    brand: 'Home',
    nav: { chat: 'Chat', moments: 'Moments', spaces: 'Spaces', inbox: 'Inbox', lab: 'Lab' },
    rail: {
      recent: 'Recent',
      settings: 'Settings',
      newChat: 'New thread',
      collapse: 'Hide sidebar (⌘\\)',
      expand: 'Show sidebar (⌘\\)',
      toLight: 'Light mode',
      toDark: 'Dark mode',
      accentTitle: 'Accent color',
      accentLabel: 'Accent',
      switchLang: 'Switch to 中文',
    },
    chat: {
      placeholder: 'Write a thought…',
      sideChat: 'Quick side chat',
      newSideChat: 'New side chat',
      startSideChat: 'Start a parallel side chat',
      sideTopicPlaceholder: 'Short topic…',
      start: 'Open',
      cancel: 'Cancel',
      searchTip: 'Quick jump ⌘K',
      branchTip: 'Open parallel side chat',
      copy: 'Copy',
      copied: 'Copied',
      pullSide: 'Side chat',
      sideLinked: 'Anchored',
      expandRef: 'Click to view cited excerpts',
      collapseRef: 'Click to hide excerpts',
      distilledTag: 'Distilled',
      openSide: 'Open side chat',
      distilledBadge: 'Distilled',
      distill: 'Distill',
      collapse: 'Hide',
      closeSide: 'Close side chat',
      distillHeading: 'Bring key takeaway back to main thread',
      distillPlaceholder: 'Summarize what to keep in the main thread…',
      noSpace: 'No linked space',
      saveMemory: 'Save to long-term memory',
      confirmDistill: 'Distill to main',
      sidePlaceholderActive: 'Explore details here without crowding main context…',
      sidePlaceholderDone: 'This side chat has been distilled as read-only',
      defaultBranchTopic: 'Quick detour',
      sideWelcome: (topic) =>
        `Opened a parallel side chat for “${topic}”. Explore freely here without crowding the main thread—click Distill anytime to bring back the conclusion.`,
      sideReply: (prompt) =>
        `Got it. Looking at “${prompt.slice(0, 32)}”, let’s pin down the minimal boundary first and distill the takeaway back to your main thread cleanly.`,
    },
    moments: {
      title: 'Moments',
      tabs: { all: 'All', reading: 'Reading', organize: 'Organized', note: 'Notes' },
      checkNow: 'Check now',
      checking: 'Checking…',
      empty: 'No moments in this category yet.',
      reactions: { more: 'More like this', noted: 'Got it' },
      pullSide: 'Side chat',
      saveToSpace: 'Save to space',
      initialLastCheck: 'Quiet checks active · Last 09:40',
      checkedNote: (time) => `Checked at ${time} · All spaces in sync`,
      checkedToast: 'Check complete — nothing urgent to interrupt you with',
    },
    spaces: {
      title: 'Spaces',
      subtitle: 'Keep ongoing projects, checklists, and linked notes in their own calm rooms',
      tabs: { user: 'My Spaces', agent: 'Autonomous' },
      newSpace: 'New Space',
      readWrite: 'Read & write',
      readOnly: 'Read-only',
      clickEditBrief: 'Click to edit brief',
      saveBrief: 'Save brief',
      cancel: 'Cancel',
      checklistTitle: 'Checklist',
      completedOf: (done, total) => `${done} of ${total} done`,
      addTaskPlaceholder: 'Add a checklist item, press Enter…',
      add: 'Add',
      artifactsTitle: 'Linked Docs & Notes',
      noArtifacts: 'No artifacts saved yet. Notes filed from Moments or Side Chats will stack neatly here.',
      dialogTitle: 'New Space',
      nameLabel: 'Space name',
      namePlaceholder: 'e.g. Reading notes, Autumn trip…',
      subLabel: 'One-line subtitle',
      subPlaceholder: 'Briefly describe what lives here',
      briefLabel: 'Context brief',
      briefPlaceholder: 'You can click to edit this anytime',
      create: 'Create space',
      defaultSub: 'Ongoing notes & milestones',
      defaultBrief: 'Click here to add goals and context.',
      firstTask: 'Gather initial reference notes',
    },
    inbox: {
      title: 'Inbox',
      subtitle: 'Only profile updates or code changes pause for your approval; routine work stays quiet.',
      pendingBadge: (n) => `${n} pending`,
      emptyTitle: 'All caught up',
      emptySub: 'Changes that need your review will wait quietly here.',
      checksum: 'Checksum',
      snapshotHint: 'Local snapshot saved automatically for instant rollback',
      notNow: 'Defer',
      approveRollout: 'Promote early',
      approveWrite: 'Approve & save',
      settledCount: (n) => `Settled (${n})`,
      approved: 'Approved',
      deferred: 'Deferred',
      undo: 'Undo',
    },
    lab: {
      title: 'Lab',
      subtitle: 'Isolated replays & inference ledger',
      tabs: { ledger: 'Ledger', traces: 'Traces' },
      ablation: 'Ablation',
      runExperiment: 'Run trial',
      running: 'Running…',
      metrics: {
        recall: 'Latest recall',
        vsBaseline: 'vs baseline',
        resurrection: 'Resurrection rate',
        zeroLeak: 'Zero revoked fact bleed',
        avgContext: 'Avg context',
        tokensPerQuery: 'tokens / retrieval',
        todayCost: 'Inference today',
        cacheHit: '84% prompt cache hit',
      },
      decisions: { live_trial: 'Live trial', promoted: 'Promoted', recorded: 'Recorded' },
      baseline: 'Baseline',
      cols: {
        split: 'Split',
        before: 'Before',
        after: 'After',
        delta: 'Delta',
        mrr: 'MRR',
        resurrection: 'Resurrection',
        tokens: 'Tokens',
      },
      viewDiff: 'View patch diff',
      hideDiff: 'Hide patch diff',
      trialHint: 'Running in isolated trial · 18h / 48h observed · Decide in Inbox',
      goInbox: 'Review in Inbox →',
      rollback: 'Roll back',
      promote: 'Promote',
      tracesTitle: 'Recent model calls',
      traceCols: {
        slot: 'Role',
        model: 'Model',
        latency: 'Latency',
        tokens: 'Tokens',
        cost: 'Est. cost',
        time: 'Time',
      },
    },
    settings: {
      title: 'Settings',
      tempoKicker: 'Collaboration pace',
      accent: 'Accent color',
      appearance: 'Appearance',
      light: 'Light',
      dark: 'Dark',
      system: 'System',
      language: 'Language',
      preferences: 'Preferences',
      quietBgTitle: 'Quiet background checks',
      quietBgDesc: 'Stay silent when periodic checks find nothing new',
      trialTitle: 'Isolated copy trials',
      trialDesc: 'Replay code edits in a sandbox copy and wait for approval',
    },
    dialogs: {
      newThreadTitle: 'New Thread',
      topicLabel: 'Thread title',
      topicPlaceholder: 'Leave blank to start right away',
      defaultNewThread: 'New Thread',
      commandLabel: 'Quick Jump',
      commandEmpty: 'No matching threads or actions',
    },
    toasts: {
      tempoSwitched: (title) => `Switched to ${title}`,
      distilledMain: 'Distilled side chat takeaway into main thread',
      distilledWithSpace: (space) => `Distilled to main thread and saved to “${space}”`,
      branchFromMoment: 'Opened a side chat from this moment',
      savedToSpace: (space) => `Saved to “${space}”`,
      briefUpdated: 'Space brief updated',
      spaceCreated: (title) => `Created space “${title}”`,
      approved: 'Approved and saved local snapshot',
      deferred: 'Deferred proposal for later',
      undone: 'Returned to pending queue',
      ablationDone: '4-dimension ablation check finished',
      experimentDone: 'Isolated replay complete — now in live trial',
      promoted: 'Promoted to stable baseline',
      rolledBack: 'Rolled back to baseline',
    },
    commands: {
      goChat: 'Go to Chat',
      goChatHint: 'Main & side chats',
      goMoments: 'Go to Moments',
      goMomentsHint: 'Checks & reading',
      goSpaces: 'Go to Spaces',
      goSpacesHint: 'Projects & notes',
      goInbox: 'Go to Inbox',
      goInboxHint: (n) => `${n} pending`,
      goLab: 'Go to Lab',
      goLabHint: 'Replay ledger',
      newChat: 'Start new thread',
      newChatHint: 'Empty workspace',
      toLight: 'Switch to Light mode',
      toDark: 'Switch to Dark mode',
      appearanceHint: 'Light / Dark',
      switchLang: 'Switch language: 中文',
      threadPrefix: 'Thread: ',
    },
  },
};

export const EN_EMPTY_STATE_DOCS: Array<{
  id: string;
  kind: DocKind;
  count: number;
  title: string;
  subtitle: string;
  prompt: string;
}> = [
  {
    id: 'ed1',
    kind: 'space',
    count: 3,
    title: 'Weekly priorities & voice sync',
    subtitle: '3 linked notes · Updated yesterday',
    prompt: 'Walk me through the two remaining items this week: retrieval ranking and the offline voice sync queue.',
  },
  {
    id: 'ed2',
    kind: 'code',
    count: 2,
    title: 'memory.ts bigram replay summary',
    subtitle: 'held_out +6.6pp · Pending review',
    prompt: 'Let’s review the short-query edge cases from the memory.ts bigram weighting replay.',
  },
  {
    id: 'ed3',
    kind: 'identity',
    count: 2,
    title: 'Evening reflection cadence draft',
    subtitle: 'STYLE.md · Drafted this morning',
    prompt: 'Talk through simplifying evening check-ins to a single gentle question.',
  },
  {
    id: 'ed4',
    kind: 'memory',
    count: 3,
    title: 'Commute voice sync timeline',
    subtitle: 'Watch chunks aligned cleanly',
    prompt: 'Check if yesterday’s subway offline voice chunks have any gaps after reconnect.',
  },
];

export const EN_INITIAL_THREADS: MockThread[] = [
  {
    id: 'main',
    title: 'Daily Conversation',
    updatedAt: '10:12',
    messages: [
      {
        id: 'm1',
        role: 'user',
        content:
          'Two things are stacked up this week: the retrieval ranking replay and the offline voice sync queue. Which is smarter to finish first?',
        createdAt: '09:54',
      },
      {
        id: 'm2',
        role: 'assistant',
        createdAt: '09:55',
        docRefs: {
          summary: 'Referenced 2 prior notes & space docs',
          kind: 'space',
          items: [
            {
              id: 'r1',
              kind: 'memory',
              title: 'Weekly schedule & Watch audio sync',
              excerpt:
                'Testing chunk deduplication after subway reconnects needs an uninterrupted 2-hour block.',
              meta: 'Memory · 140ms',
            },
            {
              id: 'r2',
              kind: 'space',
              title: 'Memory Retrieval & Zero Resurrection',
              excerpt:
                'All three benchmark splits are done; only manual spot-checking of short 2–4 char queries remains.',
              meta: 'Space note · 160ms',
            },
          ],
        },
        content:
          'Close out **retrieval ranking** first, then tackle the voice queue.\n\nThe `memory.ts` patch has already cleared all three splits in an isolated copy—only a quick look at short-query edge cases stands between you and a decision, which takes under thirty minutes. The Watch offline queue touches reconnect ordering and deserves an uninterrupted afternoon block.\n\nIf you’d like, I can drop both steps straight into their space checklists.',
      },
      {
        id: 'm3',
        role: 'system_distill',
        createdAt: '10:03',
        content:
          'Reserve Saturday afternoon for Watch offline chunk deduplication tests; wrap up the memory.ts bigram weighting check this morning.',
        distillMeta: {
          branchId: 'br-1',
          topic: 'Weekend time blocks',
          spaceTitle: 'Voice Capture & Offline Sync',
          toMemory: true,
        },
      },
      {
        id: 'm4',
        role: 'user',
        content: 'Makes sense. Let’s check the memory.ts replay first and decide on rollout tonight.',
        createdAt: '10:11',
      },
      {
        id: 'm5',
        role: 'assistant',
        createdAt: '10:12',
        docRefs: {
          summary: 'Linked memory.ts replay patch & test report',
          kind: 'code',
          items: [
            {
              id: 'r3',
              kind: 'code',
              title: 'src/agent/memory.ts · exp-204',
              excerpt:
                'held_out recall 71.4% → 78.0%, revoked resurrection 0.0%, unit suite 42/42 passing.',
              meta: 'Isolated copy · Verified',
            },
          ],
        },
        content:
          'Noted. On `memory.ts`, `held_out` recall moved from **71.4%** to **78.0%**, revoked fact resurrection stayed at **0.0%**, and average context grew by only 5 tokens.\n\nThe diff is waiting quietly in **Inbox**. Whenever you want to dig into short-query edge cases separately, pull a side chat from this message so the main thread stays clean.',
      },
    ],
  },
  {
    id: 't-audio',
    title: 'Watch chunk reconnect notes',
    updatedAt: 'Yesterday',
    messages: [
      {
        id: 'd1',
        role: 'user',
        content:
          'When signal drops in the subway and Watch queues three clips, will reconnecting upload duplicates?',
        createdAt: 'Yesterday 21:40',
      },
      {
        id: 'd2',
        role: 'assistant',
        createdAt: 'Yesterday 21:41',
        content:
          'No overwrites, and duplicates are easy to guard against. `OutboxStore.swift` tags every segment with a local UUIDv7 `chunk_id`, so checking that key in `ingest/handler.py` before disk write makes retries cleanly idempotent.',
      },
    ],
  },
  {
    id: 't-new',
    title: 'New Thread',
    updatedAt: 'Just now',
    messages: [],
  },
];

export const EN_INITIAL_BRANCHES: MockBranch[] = [
  {
    id: 'br-1',
    parentThreadId: 'main',
    anchorMessageId: 'm2',
    anchorExcerpt:
      'Close out retrieval ranking first, then tackle the voice queue. The memory.ts patch has already cleared all three splits…',
    topic: 'Weekend time blocks',
    status: 'distilled',
    spaceId: 'sp-1',
    messages: [
      {
        id: 'b1',
        role: 'user',
        content: 'Is a two-and-a-half-hour window on Saturday afternoon enough to test chunk deduplication end to end?',
        createdAt: '09:58',
      },
      {
        id: 'b2',
        role: 'assistant',
        createdAt: '09:59',
        content:
          'Plenty. Focus on two integration cases: re-sending an identical `chunk_id` after reconnect without duplicating SQLite rows, and preserving original recording timestamps when chunks arrive out of order.',
      },
    ],
  },
  {
    id: 'br-2',
    parentThreadId: 'main',
    anchorMessageId: 'm5',
    anchorExcerpt:
      'On memory.ts, held_out recall moved from 71.4% to 78.0%, revoked fact resurrection stayed at 0.0%…',
    topic: 'Short-query edge cases',
    status: 'active',
    spaceId: 'sp-2',
    messages: [
      {
        id: 'b3',
        role: 'user',
        content: 'Did any 2–3 word queries accidentally bring back older preferences we already retired?',
        createdAt: '10:13',
      },
      {
        id: 'b4',
        role: 'assistant',
        createdAt: '10:14',
        content:
          'Checked the short-query slice: boosting bigram weight recovered 3 valid matches, and every record marked `revoked` was filtered before scoring—resurrection remains strictly 0%.',
      },
    ],
  },
];

export const EN_INITIAL_MOMENTS: MockMoment[] = [
  {
    id: 'mo-1',
    category: 'reading',
    categoryLabel: 'Reading',
    title: 'A short note on single-anchor evening recall and memory consolidation',
    content:
      'Came across a concise study on episodic compression: asking yourself for **one moment worth keeping from today** outperforms long bedtime checklists—less recall interference and cleaner next-day retrieval.\n\nI drafted a light cadence adjustment in **Inbox**; if it feels right, evenings will stay down to that single question.',
    createdAt: '09:20',
    dayLabel: 'Today',
    docKind: 'identity',
    docCount: 2,
    reaction: 'more',
  },
  {
    id: 'mo-2',
    category: 'organize',
    categoryLabel: 'Organized',
    title: 'Grouped this week’s scattered offline sync notes into one place',
    content:
      'Gathered the Watch reconnect details from Tuesday through last night into **Voice Capture & Offline Sync**, highlighting the two edge cases easiest to reproduce.',
    createdAt: '21:15',
    dayLabel: 'Yesterday',
    docKind: 'space',
    docCount: 3,
  },
  {
    id: 'mo-3',
    category: 'note',
    categoryLabel: 'Notes',
    title: 'Two afternoon checks with nothing new to surface',
    content: 'Both scheduled afternoon checks saw zero changes worth interrupting your focus, so I stayed quiet.',
    createdAt: '16:08',
    dayLabel: 'Wednesday',
    docKind: 'memory',
    docCount: 1,
  },
];

export const EN_INITIAL_SPACES: MockSpace[] = [
  {
    id: 'sp-1',
    owner: 'user',
    title: 'Voice Capture & Offline Sync',
    subtitle: 'Watch segmented capture, weak-network outbox & timeline alignment',
    repoPath: '/Users/lelele/Documents/01_Projects/personal-agent/pipeline',
    accessMode: 'read_write',
    brief:
      'Ensure zero dropped or duplicated Apple Watch audio segments across commutes and dead zones while archiving full ambient audio locally on Mac.\n\nCurrent focus: idempotent retry checks when multiple chunks flush together after reconnecting.',
    checklist: [
      { id: 'c1', text: 'Verify OutboxStore UUIDv7 persistence across app restarts', done: true },
      { id: 'c2', text: 'Confirm chunk_id unique index on Mac ingest endpoint', done: true },
      { id: 'c3', text: 'Add out-of-order chunk timeline alignment unit test', done: false },
      { id: 'c4', text: 'Measure R2 burn-after-read cleanup latency over 4G', done: false },
    ],
    artifacts: [
      {
        id: 'a1',
        kind: 'code',
        title: 'Chunk Idempotency Contract',
        version: 2,
        summary: 'UUIDv7 segment key · append-only archive · 200 idempotent replay',
        content:
          'key:     chunk_id (UUIDv7, generated on Watch)\nstorage: data/raw/YYYY-MM-DD/{chunk_id}.m4a\npolicy:  append-only, duplicate chunk_id returns 200 idempotent',
      },
      {
        id: 'a2',
        kind: 'space',
        title: 'Subway Reconnect Edge-Case Log',
        version: 1,
        summary: '3 queued segments aligned in recording order after reconnect burst',
        content:
          'case_01: offline 18m -> 3 chunks queued -> reconnect burst\nresult:  all 3 ingested in order, 0 duplicates, HRV aligned',
      },
    ],
  },
  {
    id: 'sp-2',
    owner: 'user',
    title: 'Memory Retrieval & Zero Resurrection',
    subtitle: 'memory.ts hybrid ranking & offline replay evaluation',
    repoPath: '/Users/lelele/Documents/01_Projects/personal-agent/assistant/src/agent',
    accessMode: 'read_write',
    brief:
      'Lift Top-K recall on short natural queries without expanding context budgets, while holding revoked-fact resurrection strictly at 0%.',
    checklist: [
      { id: 'c5', text: 'Expand short-query bigram benchmark suite', done: true },
      { id: 'c6', text: 'Verify zero regression on held_out split in sandbox copy', done: true },
      { id: 'c7', text: 'Observe 48h live trial before promoting baseline', done: false },
    ],
    artifacts: [
      {
        id: 'a3',
        kind: 'code',
        title: 'Short-Query Bigram Weighting Replay',
        version: 3,
        summary: 'held_out Recall +6.6pp · Resurrection 0.0%',
        content: 'held_out: 71.4% -> 78.0% (+6.6pp)\nrevoked_resurrection: 0.0%\navg_tokens: 420 -> 425',
      },
    ],
  },
  {
    id: 'sp-3',
    owner: 'agent',
    title: 'Proactive Signal & Silence Boundaries',
    subtitle: 'Tracking which check-ins genuinely help and which should stay silent',
    brief:
      'Continuously calibrate daily proactive outreach so notifications fire only on concrete findings, research progress, or agreed follow-ups.',
    checklist: [
      { id: 'c8', text: 'Audit reaction signals across the past two weeks of Moments', done: true },
      { id: 'c9', text: 'Trim evening check-in prompt to a single sentence', done: false },
    ],
    artifacts: [],
  },
];

export const EN_INITIAL_APPROVALS: MockApproval[] = [
  {
    id: 'apr-1',
    kind: 'identity',
    docKind: 'identity',
    kindLabel: 'Profile · STYLE.md',
    title: 'Simplify evening check-in to a single gentle question',
    summary:
      'Replaces the three-part evening checklist with one lighter prompt before bed.',
    evidence: 'From this morning’s reading · Applies only after 22:00',
    createdAt: 'Today 09:24',
    hash: '9e2c4b8f1a77d0134c8a6209f11b',
    diff: `- Evening prompt: completed tasks, mood score, and top 3 for tomorrow.
+ Evening check-in: ask only "What is one thing worth keeping today?"`,
    status: 'pending',
  },
  {
    id: 'apr-2',
    kind: 'experiment',
    docKind: 'code',
    kindLabel: 'Code Trial · memory.ts',
    title: 'Adjust bigram ranking weight for short queries',
    summary:
      'Cleared all three splits in an isolated copy; 18h into the 48h observation window and ready for early promotion if it looks right.',
    evidence: 'held_out +6.6pp · Resurrection 0.0% · +5 context tokens',
    createdAt: 'Today 09:44',
    hash: '4b7d10e98c31a5f42290e1d7a83c',
    diff: `  const bm25 = scoreTokens(queryTokens, doc.tokens);
+ const boost = isShort(q) ? bigram(q, doc) * 0.28 : 0;
+ const combined = bm25 + boost;`,
    status: 'pending',
  },
];

export const EN_INITIAL_EXPERIMENTS: MockExperiment[] = [
  {
    id: 'exp-204',
    module: 'src/agent/memory.ts',
    hypothesis:
      'Add a lightweight bigram boost for short queries to improve recall without surfacing revoked facts.',
    decision: 'live_trial',
    createdAt: 'Today 09:42',
    baselineHash: 'a4e91c0f82',
    splits: [
      {
        split: 'dev',
        recallBefore: '73.2%',
        recallAfter: '80.5%',
        delta: '+7.3pp',
        mrr: '0.76 → 0.82',
        resurrection: '0.0%',
        tokens: '412 → 418',
      },
      {
        split: 'frozen_regression',
        recallBefore: '76.0%',
        recallAfter: '78.4%',
        delta: '+2.4pp',
        mrr: '0.79 → 0.81',
        resurrection: '0.0%',
        tokens: '398 → 401',
      },
      {
        split: 'held_out',
        recallBefore: '71.4%',
        recallAfter: '78.0%',
        delta: '+6.6pp',
        mrr: '0.72 → 0.78',
        resurrection: '0.0%',
        tokens: '420 → 425',
      },
    ],
    diff: `  const bm25 = scoreTokens(queryTokens, doc.tokens);
+ const boost = isShort(q) ? bigram(q, doc) * 0.28 : 0;
+ const combined = bm25 + boost;`,
  },
  {
    id: 'exp-198',
    module: 'slice06 · 4-dim ablation audit',
    hypothesis:
      'Verify personalization zero-resurrection, cross-task transfer, metacognitive calibration, and style stability baselines.',
    decision: 'recorded',
    createdAt: 'Yesterday 20:10',
    baselineHash: '91c2f74b10',
    splits: [
      {
        split: 'personalization',
        recallBefore: '74.0%',
        recallAfter: '79.1%',
        delta: '+5.1pp',
        mrr: '0.75 → 0.80',
        resurrection: '0.0%',
        tokens: '384 → 380',
      },
      {
        split: 'metacognition',
        recallBefore: '88.0%',
        recallAfter: '91.5%',
        delta: '+3.5pp',
        mrr: '—',
        resurrection: '0.0%',
        tokens: '310 → 306',
      },
    ],
  },
];

export function localizedGreeting(locale: Locale): string {
  const h = new Date().getHours();
  if (locale === 'en') {
    if (h < 6) return 'Quiet night';
    if (h < 12) return 'Good morning';
    if (h < 18) return 'Good afternoon';
    return 'Good evening';
  }
  if (h < 6) return '夜深了';
  if (h < 12) return '早安';
  if (h < 18) return '午后好';
  return '晚上好';
}

export function localizedDemoReply(prompt: string, locale: Locale): string {
  const clean = prompt.trim();
  if (locale === 'en') {
    return `Got it—here are the key threads around “${clean.slice(0, 38)}${clean.length > 38 ? '…' : ''}”.\n\nIf you’d like to unpack one part separately, click **Side chat** beneath this reply to open a floating panel and distill the conclusion back when ready.`;
  }
  return `收到，我顺着「${clean.slice(0, 30)}${clean.length > 30 ? '…' : ''}」先帮你理出关键线索。\n\n如果想把其中某一块拆出去细聊，直接点这句话下面的 **拉出旁聊**，右侧会浮出独立面板，聊完可以一键沉淀回主线。`;
}
