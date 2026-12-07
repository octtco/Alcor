/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Divider } from '@astryxdesign/core/Divider';
import { Drawer, DrawerHeader } from '@astryxdesign/core/Drawer';
import { Grid } from '@astryxdesign/core/Grid';
import { HStack } from '@astryxdesign/core/HStack';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { Markdown } from '@astryxdesign/core/Markdown';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { SelectableCard } from '@astryxdesign/core/SelectableCard';
import { Selector } from '@astryxdesign/core/Selector';
import { Switch } from '@astryxdesign/core/Switch';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { api } from '../api';
import { formatBytes, formatTime } from '../utils';

export type StudioTab = 'models' | 'skills' | 'identity' | 'memory' | 'tools' | 'system';

export interface StudioDrawerProps {
  isOpen: boolean;
  activeTab: StudioTab;
  onOpenChange: (open: boolean) => void;
  onTabChange: (tab: StudioTab) => void;
  pauseAllBackground: boolean;
  onToggleBackgroundPause: (paused: boolean) => Promise<void>;
  onRefreshGlobal: () => Promise<void>;
  notify: (msg: string, isError?: boolean) => void;
}

const PROTOCOL_OPTS_COMPANION = [
  { value: 'mock', label: 'mock（离线演示）' },
  { value: 'openai_responses', label: 'openai_responses' },
  { value: 'chat_completions', label: 'chat_completions' },
  { value: 'anthropic', label: 'anthropic' },
];
const PROTOCOL_OPTS_OPTIONAL = [{ value: '', label: '跟随 Companion' }, ...PROTOCOL_OPTS_COMPANION];
const VENDOR_OPTS = [
  { value: 'openai', label: 'openai' },
  { value: 'gemini', label: 'gemini' },
  { value: 'deepseek', label: 'deepseek' },
  { value: 'openrouter', label: 'openrouter' },
  { value: 'custom_relay', label: 'custom_relay' },
];
const SECRET_OPTS = [
  { value: 'OPENAI_API_KEY', label: 'OPENAI_API_KEY' },
  { value: 'GEMINI_API_KEY', label: 'GEMINI_API_KEY' },
  { value: 'ANTHROPIC_API_KEY', label: 'ANTHROPIC_API_KEY' },
  { value: 'CUSTOM_RELAY_API_KEY', label: 'CUSTOM_RELAY_API_KEY' },
];
const SCOPE_OPTS = [
  { value: 'full_trust', label: '完整信任（对话 + 记忆 + 项目）' },
  { value: 'work_only', label: '仅工作资料（不带私人记忆）' },
  { value: 'public_only', label: '仅公开资料' },
];
const WORKER_HARNESS_OPTS = [
  { value: 'balanced_sandbox', label: '沙箱三件套（推荐 6.2 Sol / 4n：bash + read + edit + Diff 海关）' },
  { value: 'pure_freehand', label: '旗舰纯 FreeHand（仅 sandbox_bash + Diff 海关）' },
  { value: 'legacy_tools', label: '旧工具兼容模式（coding_* / workspace_*）' },
];

interface SlotDraft {
  protocol: string;
  vendor: string;
  model: string;
  secretName: string;
  baseUrl: string;
  channelDataScope: string;
}

export function StudioDrawer(props: StudioDrawerProps) {
  const { isOpen, activeTab, onOpenChange, onTabChange, notify } = props;

  // Tab 1: Autonomy & Models
  const [autonomy, setAutonomy] = useState<any>({
    preset: 'research',
    autoApproveCoreIdentity: true,
    autoTrialCodeEvolution: true,
    warmCachePiggybackEnabled: true,
    proactiveOutreachEnabled: false,
    workerHarnessMode: 'balanced_sandbox',
    sandboxMeterEnabled: true,
    companionToolSlimming: true,
    liveWorkMapEnabled: true,
    readOnlyKnowledgeDirs: [] as string[],
    allowReadBoundSpaces: true,
  });
  const [newKnowledgeDir, setNewKnowledgeDir] = useState('');
  const [sandboxStatus, setSandboxStatus] = useState<any>(null);
  const [connInfo, setConnInfo] = useState<any>(null);
  const [secretKey, setSecretKey] = useState('OPENAI_API_KEY');
  const [secretVal, setSecretVal] = useState('');
  const [compSlot, setCompSlot] = useState<SlotDraft>({
    protocol: 'mock',
    vendor: 'openai',
    model: '',
    secretName: 'OPENAI_API_KEY',
    baseUrl: '',
    channelDataScope: 'full_trust',
  });
  const [workerSlot, setWorkerSlot] = useState<SlotDraft>({
    protocol: '',
    vendor: 'openai',
    model: '',
    secretName: 'OPENAI_API_KEY',
    baseUrl: '',
    channelDataScope: 'work_only',
  });
  const [utilSlot, setUtilSlot] = useState<SlotDraft>({
    protocol: '',
    vendor: 'openai',
    model: '',
    secretName: 'OPENAI_API_KEY',
    baseUrl: '',
    channelDataScope: 'public_only',
  });
  const [researchBudget, setResearchBudget] = useState<number>(0.2);
  const [proactiveCap, setProactiveCap] = useState<number>(2);
  const [webDistill, setWebDistill] = useState(false);

  // Tab 2: Skills
  const [skills, setSkills] = useState<any[]>([]);
  const [skillSlug, setSkillSlug] = useState('');
  const [skillKind, setSkillKind] = useState('method');
  const [skillTitle, setSkillTitle] = useState('');
  const [skillDesc, setSkillDesc] = useState('');
  const [skillMd, setSkillMd] = useState('');
  const [skillScriptName, setSkillScriptName] = useState('');
  const [skillScriptContent, setSkillScriptContent] = useState('');

  // Tab 3: Identity
  const [identityDocs, setIdentityDocs] = useState<any[]>([]);
  const [activeDocKey, setActiveDocKey] = useState('SOUL.md');
  const [docContent, setDocContent] = useState('');
  const [docRationale, setDocRationale] = useState('');
  const [docVersions, setDocVersions] = useState<any[]>([]);
  const [previewMd, setPreviewMd] = useState(false);

  // Tab 4: Memory & Open Loops
  const [loops, setLoops] = useState<any[]>([]);
  const [newLoopTitle, setNewLoopTitle] = useState('');
  const [memories, setMemories] = useState<any[]>([]);
  const [memSubj, setMemSubj] = useState('all');
  const [memQuery, setMemQuery] = useState('');

  // Tab 5: Tools & MCP
  const [mcpServers, setMcpServers] = useState<any[]>([]);
  const [toolsData, setToolsData] = useState<any>({ tools: [], rules: [] });
  const [mcpName, setMcpName] = useState('');
  const [mcpCmd, setMcpCmd] = useState('');
  const [mcpArgs, setMcpArgs] = useState('');

  // Tab 6: System & Fast Path
  const [launchd, setLaunchd] = useState<any>(null);
  const [routines, setRoutines] = useState<any[]>([]);
  const [backups, setBackups] = useState<any[]>([]);
  const [fpStats, setFpStats] = useState<any>(null);
  const [fpRules, setFpRules] = useState<any[]>([]);
  const [fpSubs, setFpSubs] = useState<any[]>([]);
  const [fpEvents, setFpEvents] = useState<any[]>([]);
  const [fpWorkSessions, setFpWorkSessions] = useState<any[]>([]);
  const [ruleName, setRuleName] = useState('');
  const [ruleSource, setRuleSource] = useState('*');
  const [ruleThreadPat, setRuleThreadPat] = useState('*');
  const [ruleRegex, setRuleRegex] = useState('');
  const [ruleAction, setRuleAction] = useState<'drop_noise' | 'route_worker' | 'route_space'>('drop_noise');
  const [ruleCooldown, setRuleCooldown] = useState<number>(0);
  const [subSource, setSubSource] = useState('github');
  const [subThreadKey, setSubThreadKey] = useState('');
  const [subWorkId, setSubWorkId] = useState('');
  const [subTitle, setSubTitle] = useState('');
  const [trigSource, setTrigSource] = useState('github');
  const [trigThreadKey, setTrigThreadKey] = useState('');
  const [trigTitle, setTrigTitle] = useState('');
  const [trigContent, setTrigContent] = useState('');

  const loadModelsTab = async () => {
    const [autoRes, modelRes, connRes, sbRes] = await Promise.all([
      api.getAutonomySettings(),
      api.getModelSettings(),
      api.getConnections(),
      api.getSandboxStatus(),
    ]);
    if (autoRes?.settings) setAutonomy(autoRes.settings);
    setSandboxStatus(sbRes ?? null);
    setConnInfo(connRes?.connections ?? null);
    const s = modelRes?.settings;
    if (s?.slots) {
      const c = s.slots.companion;
      if (c) {
        setCompSlot({
          protocol: c.protocol || (c.isMock ? 'mock' : 'openai_responses'),
          vendor: c.vendor || 'openai',
          model: c.model || '',
          secretName: c.secretName || 'OPENAI_API_KEY',
          baseUrl: c.baseUrl || '',
          channelDataScope: c.channelDataScope || 'full_trust',
        });
      }
      const w = s.slots.worker;
      setWorkerSlot({
        protocol: w?.inherited ? '' : w?.protocol || '',
        vendor: w?.vendor || 'openai',
        model: w?.inherited ? '' : w?.model || '',
        secretName: w?.secretName || 'OPENAI_API_KEY',
        baseUrl: w?.baseUrl || '',
        channelDataScope: w?.channelDataScope || 'work_only',
      });
      const u = s.slots.utility;
      setUtilSlot({
        protocol: u?.inherited ? '' : u?.protocol || '',
        vendor: u?.vendor || 'openai',
        model: u?.inherited ? '' : u?.model || '',
        secretName: u?.secretName || 'OPENAI_API_KEY',
        baseUrl: u?.baseUrl || '',
        channelDataScope: u?.channelDataScope || 'public_only',
      });
      setResearchBudget(Number(s.researchDailyBudgetUsd ?? 0.2));
      setProactiveCap(Number(s.proactiveDailyCap ?? 2));
      setWebDistill(Boolean(s.webUtilityDistillationEnabled));
    }
  };

  const loadSkillsTab = async () => {
    const res = await api.listSkills();
    setSkills(res?.skills || []);
  };

  const loadIdentityTab = async (docKey = activeDocKey) => {
    const [listRes, docRes] = await Promise.all([api.listIdentity(), api.getIdentityDoc(docKey)]);
    setIdentityDocs(listRes?.documents || []);
    setDocContent(docRes?.content || '');
    setDocVersions(docRes?.versions || []);
  };

  const loadMemoryTab = async (q = memQuery) => {
    const [loopRes, memRes] = await Promise.all([api.listOpenLoops(), api.listMemories(q)]);
    setLoops(loopRes?.openLoops || loopRes?.loops || []);
    setMemories(memRes?.memories || []);
  };

  const loadToolsTab = async () => {
    const [mcpRes, toolRes] = await Promise.all([api.listMcp(), api.listTools()]);
    setMcpServers(mcpRes?.servers || []);
    setToolsData(toolRes || { tools: [], rules: [] });
  };

  const loadSystemTab = async () => {
    const [lRes, rRes, bRes, fpS, fpR, fpT, fpE, wkRes] = await Promise.all([
      api.getLaunchd(),
      api.listRoutines(),
      api.listBackups(),
      api.getFastPathStatus(),
      api.listFastPathRules(),
      api.listFastPathThreads(),
      api.listFastPathEvents(15),
      api.listWork().catch(() => ({ sessions: [] })),
    ]);
    setLaunchd(lRes?.status ?? lRes?.launchd ?? lRes);
    setRoutines(rRes?.routines || []);
    setBackups(bRes?.backups || []);
    setFpStats(fpS?.stats ?? null);
    setFpRules(fpR?.rules || []);
    setFpSubs(fpT?.subscriptions || []);
    setFpEvents(fpE?.events || []);
    const wks = wkRes?.sessions || [];
    setFpWorkSessions(wks);
    if (!subWorkId && wks[0]?.id) setSubWorkId(wks[0].id);
  };

  useEffect(() => {
    if (!isOpen) return;
    const run = async () => {
      try {
        if (activeTab === 'models') await loadModelsTab();
        else if (activeTab === 'skills') await loadSkillsTab();
        else if (activeTab === 'identity') await loadIdentityTab();
        else if (activeTab === 'memory') await loadMemoryTab();
        else if (activeTab === 'tools') await loadToolsTab();
        else if (activeTab === 'system') await loadSystemTab();
      } catch (err: any) {
        notify(`加载失败：${err.message}`, true);
      }
    };
    void run();
  }, [isOpen, activeTab]);

  const buildSlotPayload = (d: SlotDraft) => ({
    protocol: d.protocol,
    model: d.model.trim() || (d.protocol === 'mock' ? 'mock-local-v1' : 'gpt-5'),
    baseUrl: d.baseUrl.trim() || undefined,
    vendor: d.vendor || undefined,
    secretName: d.secretName || undefined,
    channelDataScope: d.channelDataScope,
  });

  const filteredMemories = memories.filter((m) => memSubj === 'all' || (m.subject || 'user') === memSubj);
  const rulesByTool = new Map<string, any>((toolsData.rules || []).map((r: any) => [r.toolName, r]));

  return (
    <Drawer isOpen={isOpen} onOpenChange={onOpenChange} width={640} label="研究工作室与系统设置">
      <Layout
        header={
          <DrawerHeader
            title="研究工作室 · 认知档案与多模型"
            subtitle="Meta Astryx 配置面板"
            onOpenChange={onOpenChange}
          />
        }
        content={
          <LayoutContent padding={4}>
            <VStack gap={4}>
              <Card padding={3} variant="muted">
                <Switch
                  label="全局后台静默暂停（停止例行调度、热缓存顺风车与自主唤醒）"
                  labelPosition="start"
                  labelSpacing="spread"
                  size="sm"
                  value={props.pauseAllBackground}
                  changeAction={async (checked) => {
                    await props.onToggleBackgroundPause(checked);
                  }}
                />
              </Card>

              <TabList
                value={activeTab}
                onChange={(v) => onTabChange(v as StudioTab)}
                size="sm"
                hasDivider
              >
                <Tab value="models" label="模型与自由度" />
                <Tab value="skills" label="自造技能" />
                <Tab value="identity" label="认知档案 (.md)" />
                <Tab value="memory" label="双主体记忆" />
                <Tab value="tools" label="工具与 MCP" />
                <Tab value="system" label="直通与常驻" />
              </TabList>

              {/* TAB 1: AUTONOMY & MODELS */}
              {activeTab === 'models' && (
                <VStack gap={4}>
                  <Card padding={4}>
                    <VStack gap={3}>
                      <HStack justify="between" align="center">
                        <Heading level={4}>自主权限档位</Heading>
                        <Badge variant="info" label={autonomy.preset || 'research'} />
                      </HStack>
                      <Grid columns={3} gap={2}>
                        {[
                          ['guarded', '审慎档', '写项目/改 SOUL 需审批'],
                          ['balanced', '均衡档', '项目读写免批；SOUL 需拍板'],
                          ['research', '自由研究档', 'SOUL 自演化 + 自动 Trial'],
                        ].map(([key, name, desc]) => (
                          <SelectableCard
                            key={key}
                            label={name}
                            padding={3}
                            isSelected={autonomy.preset === key}
                            onChange={async () => {
                              const res = await api.updateAutonomySettings({ preset: key });
                              if (res?.settings) setAutonomy(res.settings);
                              notify(`已切换至「${name}」`);
                              await props.onRefreshGlobal();
                            }}
                          >
                            <VStack gap={0.5}>
                              <Text weight="semibold" size="sm">
                                {name}
                              </Text>
                              <Text type="supporting" size="xsm" color="secondary">
                                {desc}
                              </Text>
                            </VStack>
                          </SelectableCard>
                        ))}
                      </Grid>
                      <Switch
                        label="允许自主演化 SOUL.md / AGENTS.md（保留快照可回滚）"
                        size="sm"
                        value={Boolean(autonomy.autoApproveCoreIdentity)}
                        onChange={(v) => setAutonomy({ ...autonomy, autoApproveCoreIdentity: v })}
                      />
                      <Switch
                        label="允许过单测的 src/agent/** 改进自动进入单槽 Trial"
                        size="sm"
                        value={Boolean(autonomy.autoTrialCodeEvolution)}
                        onChange={(v) => setAutonomy({ ...autonomy, autoTrialCodeEvolution: v })}
                      />
                      <Switch
                        label="启用 90s 热缓存顺风车 + 18h 静默每日轻唤醒"
                        size="sm"
                        value={autonomy.warmCachePiggybackEnabled !== false}
                        onChange={(v) => setAutonomy({ ...autonomy, warmCachePiggybackEnabled: v })}
                      />
                      <Switch
                        label="允许重要进展主动在主对话轻声提醒"
                        size="sm"
                        value={Boolean(autonomy.proactiveOutreachEnabled)}
                        onChange={(v) => setAutonomy({ ...autonomy, proactiveOutreachEnabled: v })}
                      />
                      <Divider />
                      <VStack gap={2}>
                        <HStack justify="between" align="center" wrap="wrap" gap={2}>
                          <Text weight="semibold" size="sm">
                            Worker 沙箱执行策略（沙箱内免批 · 出沙箱走海关）
                          </Text>
                          <HStack gap={1.5} align="center">
                            <Badge variant="neutral" label={`底座：${sandboxStatus?.backend || 'seatbelt'}`} />
                            <Badge
                              variant={
                                sandboxStatus?.probe?.passed === true
                                  ? 'success'
                                  : sandboxStatus?.probe?.passed === false
                                    ? 'error'
                                    : 'info'
                              }
                              label={
                                sandboxStatus?.probe?.passed === true
                                  ? 'Seatbelt 探针通过'
                                  : sandboxStatus?.probe?.passed === false
                                    ? 'Seatbelt 不可用'
                                    : '按需探针校验'
                              }
                            />
                          </HStack>
                        </HStack>
                        <Selector
                          label="Worker 工具面档位（Companion 主对话始终保持轻量友好工具）"
                          size="sm"
                          value={autonomy.workerHarnessMode || 'balanced_sandbox'}
                          onChange={(v) => setAutonomy({ ...autonomy, workerHarnessMode: v || 'balanced_sandbox' })}
                          options={WORKER_HARNESS_OPTS}
                        />
                        <Switch
                          label="启用每轮资源仪表盘 [meter]（步数 / 上下文 / 缓存命中 / 剩余预算）"
                          size="sm"
                          value={autonomy.sandboxMeterEnabled !== false}
                          onChange={(v) => setAutonomy({ ...autonomy, sandboxMeterEnabled: v })}
                        />
                        <Switch
                          label="Companion 主对话工具瘦身 + 按需发现（仅常驻核心工具 + tool_search，保护老对话模型）"
                          size="sm"
                          value={autonomy.companionToolSlimming !== false}
                          onChange={(v) => setAutonomy({ ...autonomy, companionToolSlimming: v })}
                        />
                        <Switch
                          label="主对话注入 5 行「活地图」（活跃 Space / Worker / 待审 Diff / Fast Path 线索）"
                          size="sm"
                          value={autonomy.liveWorkMapEnabled !== false}
                          onChange={(v) => setAutonomy({ ...autonomy, liveWorkMapEnabled: v })}
                        />
                      </VStack>
                      <HStack justify="end">
                        <Button
                          label="保存自由度与沙箱设置"
                          variant="secondary"
                          size="sm"
                          clickAction={async () => {
                            const res = await api.updateAutonomySettings({
                              autoApproveCoreIdentity: autonomy.autoApproveCoreIdentity,
                              autoTrialCodeEvolution: autonomy.autoTrialCodeEvolution,
                              warmCachePiggybackEnabled: autonomy.warmCachePiggybackEnabled,
                              proactiveOutreachEnabled: autonomy.proactiveOutreachEnabled,
                              workerHarnessMode: autonomy.workerHarnessMode || 'balanced_sandbox',
                              sandboxMeterEnabled: autonomy.sandboxMeterEnabled !== false,
                              companionToolSlimming: autonomy.companionToolSlimming !== false,
                              liveWorkMapEnabled: autonomy.liveWorkMapEnabled !== false,
                              allowReadBoundSpaces: autonomy.allowReadBoundSpaces !== false,
                            });
                            if (res?.settings) setAutonomy(res.settings);
                            notify('自由度与沙箱策略已保存');
                            await props.onRefreshGlobal();
                          }}
                        />
                      </HStack>
                    </VStack>
                  </Card>

                  <Card padding={4}>
                    <VStack gap={3}>
                      <HStack justify="between" align="center" wrap="wrap" gap={2}>
                        <Heading level={4}>显式授权的只读知识库目录</Heading>
                        <Badge variant="neutral" label={`${(autonomy.readOnlyKnowledgeDirs || []).length} 个目录`} />
                      </HStack>
                      <Text type="supporting" size="xsm" color="secondary">
                        授权后主对话可直接通过 knowledge_read 只读搜索和查阅这些目录（例如 Obsidian / 剪藏库），不可写入，且硬拦截 ~/.ssh、钥匙串与生产库。
                      </Text>
                      <Switch
                        label="同时允许主对话只读查阅已绑定 Space 的项目目录"
                        size="sm"
                        value={autonomy.allowReadBoundSpaces !== false}
                        changeAction={async (checked) => {
                          const res = await api.updateAutonomySettings({ allowReadBoundSpaces: checked });
                          if (res?.settings) setAutonomy(res.settings);
                          notify(checked ? '已允许主对话只读查阅已绑定 Space 目录' : '已关闭主对话只读查阅 Space 目录');
                        }}
                      />
                      <HStack gap={2} align="end">
                        <div style={{ flex: 1 }}>
                          <TextInput
                            label="添加只读目录绝对路径"
                            isLabelHidden
                            size="sm"
                            value={newKnowledgeDir}
                            onChange={setNewKnowledgeDir}
                            placeholder="/Users/lelele/Documents/02_Knowledge/PersonalKnowledge"
                          />
                        </div>
                        <Button
                          label="添加目录"
                          variant="secondary"
                          size="sm"
                          isDisabled={!newKnowledgeDir.trim()}
                          clickAction={async () => {
                            const nextDirs = [...(autonomy.readOnlyKnowledgeDirs || []), newKnowledgeDir.trim()];
                            const res = await api.updateAutonomySettings({ readOnlyKnowledgeDirs: nextDirs });
                            if (res?.settings) setAutonomy(res.settings);
                            setNewKnowledgeDir('');
                            notify('已添加只读知识库目录');
                            await props.onRefreshGlobal();
                          }}
                        />
                      </HStack>
                      {(autonomy.readOnlyKnowledgeDirs || []).length > 0 && (
                        <VStack gap={1.5}>
                          {(autonomy.readOnlyKnowledgeDirs || []).map((dir: string) => (
                            <HStack key={dir} justify="between" align="center" gap={2}>
                              <Text type="code" size="xsm">
                                {dir}
                              </Text>
                              <Button
                                label="移除"
                                variant="ghost"
                                size="sm"
                                clickAction={async () => {
                                  const nextDirs = (autonomy.readOnlyKnowledgeDirs || []).filter((d: string) => d !== dir);
                                  const res = await api.updateAutonomySettings({ readOnlyKnowledgeDirs: nextDirs });
                                  if (res?.settings) setAutonomy(res.settings);
                                  notify('已移除只读目录授权');
                                  await props.onRefreshGlobal();
                                }}
                              />
                            </HStack>
                          ))}
                        </VStack>
                      )}
                    </VStack>
                  </Card>

                  <Card padding={4}>
                    <VStack gap={3}>
                      <HStack justify="between" align="center">
                        <Heading level={4}>macOS 钥匙串密钥保险箱</Heading>
                        <Badge
                          variant="neutral"
                          label={connInfo?.storeKind === 'keychain' ? 'Keychain' : '本机 0600 文件'}
                        />
                      </HStack>
                      <HStack gap={2} align="end">
                        <div style={{ flex: 1 }}>
                          <Selector
                            label="选择密钥名"
                            size="sm"
                            value={secretKey}
                            onChange={(v) => setSecretKey(v || 'OPENAI_API_KEY')}
                            options={[
                              ...SECRET_OPTS,
                              { value: 'TELEGRAM_BOT_TOKEN', label: 'TELEGRAM_BOT_TOKEN' },
                            ]}
                          />
                        </div>
                        <Button
                          label="清除密钥"
                          variant="destructive"
                          size="sm"
                          clickAction={async () => {
                            await api.deleteSecret(secretKey);
                            notify(`已清除 ${secretKey}`);
                            await Promise.all([loadModelsTab(), props.onRefreshGlobal()]);
                          }}
                        />
                      </HStack>
                      <HStack gap={2} align="end">
                        <div style={{ flex: 1 }}>
                          <TextInput
                            type="password"
                            label="API Key"
                            isLabelHidden
                            size="sm"
                            value={secretVal}
                            onChange={setSecretVal}
                            placeholder="粘贴真实 API Key 存入钥匙串…"
                          />
                        </div>
                        <Button
                          label="存入钥匙串"
                          variant="primary"
                          size="sm"
                          isDisabled={!secretVal.trim()}
                          clickAction={async () => {
                            await api.setSecret(secretKey, secretVal.trim());
                            setSecretVal('');
                            notify(`已安全存入 ${secretKey}`);
                            await Promise.all([loadModelsTab(), props.onRefreshGlobal()]);
                          }}
                        />
                      </HStack>
                      {secretKey === 'CUSTOM_RELAY_API_KEY' && (
                        <Text type="supporting" size="xsm" color="secondary">
                          提示：此处仅安全保存密钥；自定义中转的 Base URL 请在下方「三槽位模型路由」中对应槽位的「自定义 Base URL」栏填写。
                        </Text>
                      )}
                    </VStack>
                  </Card>

                  <Card padding={4}>
                    <VStack gap={4}>
                      <Heading level={4}>三槽位模型路由与数据范围</Heading>

                      {[
                        ['1. Companion 主槽位', compSlot, setCompSlot, PROTOCOL_OPTS_COMPANION],
                        ['2. Worker 编码深研槽位', workerSlot, setWorkerSlot, PROTOCOL_OPTS_OPTIONAL],
                        ['3. Utility 轻量清洗槽位', utilSlot, setUtilSlot, PROTOCOL_OPTS_OPTIONAL],
                      ].map(([label, draft, setter, protoOpts]: any) => (
                        <VStack key={label} gap={2}>
                          <Text weight="semibold" size="sm">
                            {label}
                          </Text>
                          <Grid columns={2} gap={2}>
                            <Selector
                              label="协议"
                              size="sm"
                              value={draft.protocol}
                              onChange={(v) => setter({ ...draft, protocol: v ?? '' })}
                              options={protoOpts}
                            />
                            <Selector
                              label="供应商"
                              size="sm"
                              value={draft.vendor}
                              onChange={(v) => setter({ ...draft, vendor: v || 'openai' })}
                              options={VENDOR_OPTS}
                            />
                            <TextInput
                              label="模型名"
                              size="sm"
                              value={draft.model}
                              onChange={(v) => setter({ ...draft, model: v })}
                              placeholder="如 gpt-5 / claude-sonnet-4-5"
                            />
                            <Selector
                              label="绑定密钥"
                              size="sm"
                              value={draft.secretName}
                              onChange={(v) => setter({ ...draft, secretName: v || 'OPENAI_API_KEY' })}
                              options={SECRET_OPTS}
                            />
                            <TextInput
                              type="url"
                              label={draft.vendor === 'custom_relay' ? '自定义 Base URL（中转必填）' : '自定义 Base URL'}
                              size="sm"
                              value={draft.baseUrl}
                              onChange={(v) => setter({ ...draft, baseUrl: v })}
                              placeholder={
                                draft.vendor === 'custom_relay'
                                  ? 'https://your-relay.example.com/v1'
                                  : '可选（留空使用官方默认地址）'
                              }
                            />
                            <Selector
                              label="渠道数据范围"
                              size="sm"
                              value={draft.channelDataScope}
                              onChange={(v) => setter({ ...draft, channelDataScope: v || 'work_only' })}
                              options={SCOPE_OPTS}
                            />
                          </Grid>
                          <Divider />
                        </VStack>
                      ))}

                      <Grid columns={2} gap={2}>
                        <NumberInput
                          label="后台研究日预算上限 (USD)"
                          size="sm"
                          value={researchBudget}
                          onChange={(v) => setResearchBudget(typeof v === 'number' ? v : 0.2)}
                          min={0}
                          max={50}
                          step={0.05}
                        />
                        <NumberInput
                          label="每日主动提醒上限"
                          size="sm"
                          value={proactiveCap}
                          onChange={(v) => setProactiveCap(typeof v === 'number' ? v : 2)}
                          min={0}
                          max={20}
                          step={1}
                          isIntegerOnly
                        />
                      </Grid>

                      <Switch
                        label="抓取外部网页时启用 Utility 槽位做无工具只读清洗"
                        size="sm"
                        value={webDistill}
                        onChange={setWebDistill}
                      />

                      <HStack justify="end">
                        <Button
                          label="保存模型路由与渠道范围（热生效）"
                          variant="primary"
                          size="sm"
                          clickAction={async () => {
                            await api.updateModelSettings({
                              companion: buildSlotPayload(compSlot),
                              worker: workerSlot.protocol ? buildSlotPayload(workerSlot) : null,
                              utility: utilSlot.protocol ? buildSlotPayload(utilSlot) : null,
                              slotScopes: {
                                companion: compSlot.channelDataScope,
                                worker: workerSlot.channelDataScope,
                                utility: utilSlot.channelDataScope,
                              },
                              researchDailyBudgetUsd: researchBudget,
                              proactiveDailyCap: proactiveCap,
                              proactiveOutreachEnabled: Boolean(autonomy.proactiveOutreachEnabled),
                              webUtilityDistillationEnabled: webDistill,
                            });
                            notify('三槽位模型路由与渠道范围已热生效');
                            await Promise.all([loadModelsTab(), props.onRefreshGlobal()]);
                          }}
                        />
                      </HStack>
                    </VStack>
                  </Card>
                </VStack>
              )}

              {/* TAB 2: SKILLS */}
              {activeTab === 'skills' && (
                <VStack gap={4}>
                  <Card padding={4} variant="muted">
                    <Collapsible defaultIsOpen={false} trigger={<Text weight="semibold">+ 创建或整篇重写本地 Skill</Text>}>
                      <VStack gap={2} paddingBlockStart={3}>
                        <Grid columns={2} gap={2}>
                          <TextInput
                            label="slug"
                            size="sm"
                            value={skillSlug}
                            onChange={setSkillSlug}
                            placeholder="如 paper-synthesis"
                          />
                          <Selector
                            label="类型"
                            size="sm"
                            value={skillKind}
                            onChange={(v) => setSkillKind(v || 'method')}
                            options={[
                              { value: 'method', label: 'method（方法 SKILL.md）' },
                              { value: 'script', label: 'script（沙箱脚本）' },
                              { value: 'hybrid', label: 'hybrid（方法 + 脚本）' },
                            ]}
                          />
                        </Grid>
                        <TextInput label="标题" size="sm" value={skillTitle} onChange={setSkillTitle} />
                        <TextInput label="触发场景简述" size="sm" value={skillDesc} onChange={setSkillDesc} />
                        <TextArea label="SKILL.md 正文" rows={5} value={skillMd} onChange={setSkillMd} />
                        {skillKind !== 'method' && (
                          <>
                            <TextInput
                              label="入口脚本名"
                              size="sm"
                              value={skillScriptName}
                              onChange={setSkillScriptName}
                              placeholder="如 run.ts"
                            />
                            <TextArea
                              label="沙箱脚本源码"
                              rows={4}
                              value={skillScriptContent}
                              onChange={setSkillScriptContent}
                            />
                          </>
                        )}
                        <Button
                          label="整篇写入并生成快照"
                          variant="primary"
                          size="sm"
                          isDisabled={!skillSlug.trim() || !skillTitle.trim() || !skillMd.trim()}
                          clickAction={async () => {
                            await api.upsertSkill({
                              slug: skillSlug.trim(),
                              kind: skillKind,
                              title: skillTitle.trim(),
                              description: skillDesc.trim(),
                              markdown: skillMd,
                              entryScript: skillScriptName.trim() || null,
                              scriptContent: skillScriptContent || undefined,
                            });
                            notify(`已保存 Skill：${skillSlug.trim()}`);
                            setSkillSlug('');
                            setSkillTitle('');
                            setSkillDesc('');
                            setSkillMd('');
                            setSkillScriptName('');
                            setSkillScriptContent('');
                            await loadSkillsTab();
                          }}
                        />
                      </VStack>
                    </Collapsible>
                  </Card>

                  {skills.length === 0 ? (
                    <Text color="secondary" size="sm">
                      尚未沉淀本地 Skill。日常对话 0 目录注入，仅按任务本地匹配挂载 Top-3。
                    </Text>
                  ) : (
                    skills.map((sk) => (
                      <Card key={sk.slug} padding={3}>
                        <VStack gap={2}>
                          <HStack justify="between" align="center" wrap="wrap" gap={2}>
                            <HStack gap={1.5} align="center">
                              <Text weight="semibold" size="sm">
                                {sk.title}
                              </Text>
                              <Badge variant="neutral" label={sk.kind} />
                              <Badge variant={sk.status === 'active' ? 'success' : 'warning'} label={sk.status} />
                            </HStack>
                            <Text type="supporting" size="xsm" color="secondary">
                              v{sk.version} · 使用 {sk.usedCount} · 有帮助 {sk.helpfulCount} / 扣分 {sk.unhelpfulCount}
                            </Text>
                          </HStack>
                          <Text size="sm" color="secondary">
                            {sk.description}
                          </Text>
                          <HStack gap={1.5}>
                            <Button
                              label="载入编辑"
                              variant="secondary"
                              size="sm"
                              clickAction={async () => {
                                const detail = await api.getSkill(sk.slug);
                                setSkillSlug(detail.skill.slug);
                                setSkillKind(detail.skill.kind || 'method');
                                setSkillTitle(detail.skill.title || '');
                                setSkillDesc(detail.skill.description || '');
                                setSkillMd(detail.markdown || '');
                                setSkillScriptName(detail.skill.entryScript || '');
                                setSkillScriptContent(detail.scriptContent || '');
                                notify(`已载入 ${sk.slug} 到上方表单`);
                              }}
                            />
                            <Button
                              label={sk.status === 'active' ? '置为休眠' : '重新启用'}
                              variant="ghost"
                              size="sm"
                              clickAction={async () => {
                                const nextStatus = sk.status === 'active' ? 'dormant' : 'active';
                                await api.patchSkill(sk.slug, { status: nextStatus });
                                notify(`已将 ${sk.slug} 置为 ${nextStatus}`);
                                await loadSkillsTab();
                              }}
                            />
                          </HStack>
                        </VStack>
                      </Card>
                    ))
                  )}
                </VStack>
              )}

              {/* TAB 3: IDENTITY */}
              {activeTab === 'identity' && (
                <VStack gap={4}>
                  <SegmentedControl
                    label="选择认知档案"
                    layout="fill"
                    size="sm"
                    value={activeDocKey}
                    onChange={(k) => {
                      setActiveDocKey(k);
                      void loadIdentityTab(k);
                    }}
                  >
                    <SegmentedControlItem value="SOUL.md" label="SOUL.md" />
                    <SegmentedControlItem value="STYLE.md" label="STYLE.md" />
                    <SegmentedControlItem value="USER.md" label="USER.md" />
                    <SegmentedControlItem value="AGENTS.md" label="AGENTS.md" />
                  </SegmentedControl>

                  <Card padding={4}>
                    <VStack gap={3}>
                      <HStack justify="between" align="center">
                        <Text weight="semibold" size="sm">
                          {activeDocKey}（磁盘真源 · 自动留存不可变快照）
                        </Text>
                        <Button
                          label={previewMd ? '返回编辑' : '预览 Markdown'}
                          variant="ghost"
                          size="sm"
                          onClick={() => setPreviewMd(!previewMd)}
                        />
                      </HStack>
                      {previewMd ? (
                        <Markdown>{docContent}</Markdown>
                      ) : (
                        <TextArea
                          label="文档内容"
                          isLabelHidden
                          rows={10}
                          value={docContent}
                          onChange={setDocContent}
                        />
                      )}
                      <TextInput
                        label="修改原因备注"
                        isLabelHidden
                        size="sm"
                        value={docRationale}
                        onChange={setDocRationale}
                        placeholder="本次修改原因（可选，记入版本快照）"
                      />
                      <HStack justify="end">
                        <Button
                          label="写回磁盘并生成快照"
                          variant="primary"
                          size="sm"
                          clickAction={async () => {
                            await api.updateIdentityDoc(activeDocKey, docContent, docRationale.trim() || 'Web 控制台编辑');
                            setDocRationale('');
                            notify(`已保存 ${activeDocKey} 并生成快照`);
                            await Promise.all([loadIdentityTab(activeDocKey), props.onRefreshGlobal()]);
                          }}
                        />
                      </HStack>
                    </VStack>
                  </Card>

                  <VStack gap={2}>
                    <Heading level={5}>历史快照与回滚（{docVersions.length}）</Heading>
                    {docVersions.slice(0, 12).map((rev) => (
                      <Card key={rev.id} padding={3} variant="muted">
                        <VStack gap={2}>
                          <HStack justify="between" align="center" wrap="wrap" gap={2}>
                            <HStack gap={1.5} align="center">
                              <Badge variant={rev.status === 'active' ? 'success' : 'neutral'} label={`v${rev.version} · ${rev.status}`} />
                              <Text size="xsm" color="secondary">
                                {rev.actor} · {formatTime(rev.createdAt)}
                              </Text>
                            </HStack>
                            {rev.status !== 'active' && rev.status !== 'pending_approval' && (
                              <Button
                                label="回滚到此版本"
                                variant="ghost"
                                size="sm"
                                clickAction={async () => {
                                  await api.rollbackIdentityDoc(activeDocKey, rev.version);
                                  notify(`已回滚 ${activeDocKey} 至 v${rev.version}`);
                                  await Promise.all([loadIdentityTab(activeDocKey), props.onRefreshGlobal()]);
                                }}
                              />
                            )}
                          </HStack>
                          {rev.rationale && <Text size="xsm">{rev.rationale}</Text>}
                          {rev.diffText && (
                            <Collapsible defaultIsOpen={false} trigger={<Text size="xsm" color="secondary">查看 Diff</Text>}>
                              <CodeBlock code={rev.diffText} language="markdown" isDiff maxHeight={200} />
                            </Collapsible>
                          )}
                        </VStack>
                      </Card>
                    ))}
                  </VStack>
                </VStack>
              )}

              {/* TAB 4: MEMORY & OPEN LOOPS */}
              {activeTab === 'memory' && (
                <VStack gap={4}>
                  <Card padding={4}>
                    <VStack gap={3}>
                      <Heading level={4}>未闭环事项（open_loops）</Heading>
                      <HStack gap={2}>
                        <div style={{ flex: 1 }}>
                          <TextInput
                            label="新事项"
                            isLabelHidden
                            size="sm"
                            value={newLoopTitle}
                            onChange={setNewLoopTitle}
                            placeholder="新增待跟进事项…"
                          />
                        </div>
                        <Button
                          label="添加"
                          variant="primary"
                          size="sm"
                          isDisabled={!newLoopTitle.trim()}
                          clickAction={async () => {
                            await api.addOpenLoop(newLoopTitle.trim());
                            setNewLoopTitle('');
                            await loadMemoryTab();
                          }}
                        />
                      </HStack>
                      {loops.map((lp) => (
                        <HStack key={lp.id} justify="between" align="center">
                          <Text size="sm" hasStrikethrough={lp.status === 'done' || lp.status === 'dismissed'}>
                            {lp.title}
                          </Text>
                          {lp.status === 'open' && (
                            <Button
                              label="标记完成"
                              variant="ghost"
                              size="sm"
                              clickAction={async () => {
                                try {
                                  await api.updateOpenLoop(lp.id, 'done');
                                  await loadMemoryTab();
                                } catch (err: any) {
                                  notify(`更新失败：${err.message}`, true);
                                }
                              }}
                            />
                          )}
                        </HStack>
                      ))}
                    </VStack>
                  </Card>

                  <VStack gap={3}>
                    <Heading level={4}>分层双主体记忆库</Heading>
                    <SegmentedControl label="记忆主体" layout="fill" size="sm" value={memSubj} onChange={setMemSubj}>
                      <SegmentedControlItem value="all" label="全部" />
                      <SegmentedControlItem value="user" label="关于我" />
                      <SegmentedControlItem value="agent" label="她的札记" />
                    </SegmentedControl>
                    <HStack gap={2}>
                      <div style={{ flex: 1 }}>
                        <TextInput
                          label="检索记忆"
                          isLabelHidden
                          size="sm"
                          value={memQuery}
                          onChange={setMemQuery}
                          placeholder="输入关键词检索…"
                        />
                      </div>
                      <Button label="检索" variant="secondary" size="sm" clickAction={() => loadMemoryTab(memQuery)} />
                    </HStack>
                    {filteredMemories.slice(0, 30).map((m) => (
                      <Card key={m.id} padding={3} variant="muted">
                        <VStack gap={1.5}>
                          <HStack justify="between" align="center" wrap="wrap" gap={1.5}>
                            <HStack gap={1.5}>
                              <Badge variant="neutral" label={m.subject || 'user'} />
                              <Badge variant="info" label={m.kind} />
                              {m.tier && <Badge variant="neutral" label={m.tier} />}
                            </HStack>
                            <HStack gap={1}>
                              <Button
                                label="纠偏"
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  const truth = window.prompt('输入修正后的事实：', m.content);
                                  if (!truth?.trim()) return;
                                  void api.correctMemory(m.id, truth.trim()).then(() => {
                                    notify('已记录纠偏并失效旧记忆');
                                    return loadMemoryTab();
                                  });
                                }}
                              />
                              <Button
                                label="彻底抹除"
                                variant="destructive"
                                size="sm"
                                clickAction={async () => {
                                  await api.privacyPurgeMemory(m.id);
                                  notify('已彻底抹除该记忆');
                                  await loadMemoryTab();
                                }}
                              />
                            </HStack>
                          </HStack>
                          <Text size="sm">{m.content}</Text>
                        </VStack>
                      </Card>
                    ))}
                  </VStack>
                </VStack>
              )}

              {/* TAB 5: TOOLS & MCP */}
              {activeTab === 'tools' && (
                <VStack gap={4}>
                  <Card padding={4}>
                    <VStack gap={3}>
                      <Heading level={4}>本地 MCP Server</Heading>
                      <TextInput label="名称" size="sm" value={mcpName} onChange={setMcpName} placeholder="notes_mcp" />
                      <Grid columns={2} gap={2}>
                        <TextInput label="启动命令" size="sm" value={mcpCmd} onChange={setMcpCmd} placeholder="bun / npx" />
                        <TextInput label="参数（空格分隔）" size="sm" value={mcpArgs} onChange={setMcpArgs} />
                      </Grid>
                      <Button
                        label="登记 MCP（默认禁用）"
                        variant="secondary"
                        size="sm"
                        isDisabled={!mcpName.trim() || !mcpCmd.trim()}
                        clickAction={async () => {
                          await api.registerMcp({
                            name: mcpName.trim(),
                            command: mcpCmd.trim(),
                            args: mcpArgs.trim() ? mcpArgs.trim().split(/\s+/) : [],
                          });
                          setMcpName('');
                          setMcpCmd('');
                          setMcpArgs('');
                          notify('已登记 MCP Server');
                          await loadToolsTab();
                        }}
                      />
                      {mcpServers.map((s) => (
                        <HStack key={s.id} justify="between" align="center">
                          <VStack gap={0.5}>
                            <Text weight="semibold" size="sm">
                              {s.name}
                            </Text>
                            <Text type="code" size="xsm" color="secondary">
                              {s.command} {(s.args || []).join(' ')}
                            </Text>
                          </VStack>
                          <Button
                            label={s.enabled ? '禁用' : '启用'}
                            variant={s.enabled ? 'destructive' : 'secondary'}
                            size="sm"
                            clickAction={async () => {
                              if (s.enabled) await api.disableMcp(s.id);
                              else await api.enableMcp(s.id);
                              await loadToolsTab();
                            }}
                          />
                        </HStack>
                      ))}
                    </VStack>
                  </Card>

                  <VStack gap={2}>
                    <Heading level={4}>工具四档权限策略</Heading>
                    {(toolsData.tools || []).map((t: any) => {
                      const rule = rulesByTool.get(t.name);
                      const mode = rule?.mode || t.defaultPermission || 'auto_allow';
                      const enabled = rule ? rule.enabled !== false : true;
                      return (
                        <Card key={t.name} padding={3} variant="muted">
                          <HStack justify="between" align="center" wrap="wrap" gap={2}>
                            <VStack gap={0.5} style={{ maxWidth: 260 }}>
                              <Text type="code" size="sm" weight="semibold">
                                {t.name}
                              </Text>
                              <Text type="supporting" size="xsm" color="secondary">
                                {t.description}
                              </Text>
                            </VStack>
                            <HStack gap={2} align="center">
                              <Selector
                                label="权限档位"
                                isLabelHidden
                                size="sm"
                                width={150}
                                value={mode}
                                onChange={(v) => {
                                  if (!v) return;
                                  void api
                                    .updateToolPolicy(t.name, v, enabled)
                                    .then(() => loadToolsTab())
                                    .catch((err: any) => notify(`更新权限策略失败：${err.message}`, true));
                                }}
                                options={[
                                  { value: 'auto_allow', label: '自动放行' },
                                  { value: 'scoped', label: '作用域内放行' },
                                  { value: 'single_approval', label: '单次审批' },
                                  { value: 'deny', label: '禁用' },
                                ]}
                              />
                            </HStack>
                          </HStack>
                        </Card>
                      );
                    })}
                  </VStack>
                </VStack>
              )}

              {/* TAB 6: FAST PATH & SYSTEM */}
              {activeTab === 'system' && (
                <VStack gap={4}>
                  <Card padding={4}>
                    <VStack gap={3}>
                      <HStack justify="between" align="center" wrap="wrap" gap={2}>
                        <Heading level={4}>Fast Path 事件直通与程序滤噪</Heading>
                        <HStack gap={1.5} wrap="wrap">
                          <Badge variant="success" label={`直通 Worker ${fpStats?.fastPathWorker ?? 0}`} />
                          <Badge variant="neutral" label={`零成本滤噪 ${fpStats?.filteredNoise ?? 0}`} />
                          <Badge variant="info" label={`冷启动 ${fpStats?.slowPathRouter ?? 0}`} />
                          <Badge variant="purple" label={`活跃订阅 ${fpStats?.activeSubscriptions ?? 0}`} />
                        </HStack>
                      </HStack>
                      <Text type="supporting" size="xsm" color="secondary">
                        外部触发器先过第 1 层程序滤噪（零 Token）；已订阅 Thread 绕过 Companion 主对话直接投递给对应 Worker；仅全新有效线索进入 Slow Path 冷启动。
                      </Text>

                      <Collapsible
                        defaultIsOpen={false}
                        trigger={
                          <Text weight="semibold" size="sm">
                            + 绑定 Thread 订阅直通（让某线索直接投给指定 Worker）
                          </Text>
                        }
                      >
                        <VStack gap={2} paddingBlockStart={2}>
                          <Grid columns={2} gap={2}>
                            <TextInput label="来源 source" size="sm" value={subSource} onChange={setSubSource} placeholder="github / ci / watch" />
                            <TextInput label="线索 threadKey" size="sm" value={subThreadKey} onChange={setSubThreadKey} placeholder="pr:42 / ci:main" />
                          </Grid>
                          <Grid columns={2} gap={2}>
                            <Selector
                              label="目标 Worker 会话"
                              size="sm"
                              value={subWorkId}
                              onChange={(v) => setSubWorkId(v || '')}
                              options={
                                fpWorkSessions.length > 0
                                  ? fpWorkSessions.map((w) => ({ value: w.id, label: `${w.title} (${w.status})` }))
                                  : [{ value: '', label: '暂无 Work 会话，请先在空间中发起任务' }]
                              }
                            />
                            <TextInput label="备注标题（可选）" size="sm" value={subTitle} onChange={setSubTitle} placeholder="PR #42 自动跟进" />
                          </Grid>
                          <HStack justify="end">
                            <Button
                              label="创建直通订阅"
                              variant="primary"
                              size="sm"
                              isDisabled={!subSource.trim() || !subThreadKey.trim() || !subWorkId}
                              clickAction={async () => {
                                await api.subscribeFastPathThread({
                                  source: subSource.trim(),
                                  threadKey: subThreadKey.trim(),
                                  workSessionId: subWorkId,
                                  title: subTitle.trim() || undefined,
                                });
                                setSubThreadKey('');
                                setSubTitle('');
                                notify('已建立 Fast Path 线程直通订阅');
                                await loadSystemTab();
                              }}
                            />
                          </HStack>
                        </VStack>
                      </Collapsible>

                      {fpSubs.length > 0 && (
                        <VStack gap={1.5}>
                          {fpSubs.map((sub) => (
                            <Card key={sub.id} padding={2.5} variant="muted">
                              <HStack justify="between" align="center" wrap="wrap" gap={2}>
                                <VStack gap={0.5}>
                                  <HStack gap={1.5} align="center">
                                    <Badge
                                      variant={sub.status === 'active' ? 'success' : sub.status === 'paused' ? 'warning' : 'neutral'}
                                      label={sub.status}
                                    />
                                    <Text type="code" size="xsm" weight="semibold">
                                      {sub.source}:{sub.threadKey}
                                    </Text>
                                    <Badge variant="neutral" label={`${sub.eventCount ?? 0} 次直通`} />
                                  </HStack>
                                  <Text type="supporting" size="xsm" color="secondary">
                                    Worker: {sub.workSessionId}
                                    {sub.title ? ` · ${sub.title}` : ''}
                                  </Text>
                                </VStack>
                                <HStack gap={1}>
                                  <Button
                                    label={sub.status === 'active' ? '暂停' : '恢复'}
                                    variant="ghost"
                                    size="sm"
                                    clickAction={async () => {
                                      await api.updateFastPathThreadStatus(sub.id, sub.status === 'active' ? 'paused' : 'active');
                                      await loadSystemTab();
                                    }}
                                  />
                                  <Button
                                    label="移除"
                                    variant="destructive"
                                    size="sm"
                                    clickAction={async () => {
                                      await api.deleteFastPathThread(sub.id);
                                      await loadSystemTab();
                                    }}
                                  />
                                </HStack>
                              </HStack>
                            </Card>
                          ))}
                        </VStack>
                      )}

                      <Divider />

                      <Collapsible
                        defaultIsOpen={false}
                        trigger={
                          <Text weight="semibold" size="sm">
                            + 新建第 1 层程序滤噪 / 冷却规则（零 LLM 开销）
                          </Text>
                        }
                      >
                        <VStack gap={2} paddingBlockStart={2}>
                          <Grid columns={2} gap={2}>
                            <TextInput label="规则名称" size="sm" value={ruleName} onChange={setRuleName} placeholder="忽略机器人心跳" />
                            <Selector
                              label="动作"
                              size="sm"
                              value={ruleAction}
                              onChange={(v) => setRuleAction((v as any) || 'drop_noise')}
                              options={[
                                { value: 'drop_noise', label: '直接滤噪丢弃 (drop_noise)' },
                                { value: 'route_worker', label: '自动绑定 Worker (route_worker)' },
                                { value: 'route_space', label: '归类到空间冷启动 (route_space)' },
                              ]}
                            />
                            <TextInput label="来源 source" size="sm" value={ruleSource} onChange={setRuleSource} placeholder="* 或 github" />
                            <TextInput label="线索匹配 pattern" size="sm" value={ruleThreadPat} onChange={setRuleThreadPat} placeholder="* 或 pr:*" />
                            <TextInput label="内容正则（可选）" size="sm" value={ruleRegex} onChange={setRuleRegex} placeholder="dependabot|heartbeat" />
                            <NumberInput
                              label="冷却秒数 (cooldown)"
                              size="sm"
                              value={ruleCooldown}
                              onChange={(v) => setRuleCooldown(typeof v === 'number' ? v : 0)}
                              min={0}
                              max={86400}
                              isIntegerOnly
                            />
                          </Grid>
                          <HStack justify="end">
                            <Button
                              label="添加规则"
                              variant="secondary"
                              size="sm"
                              isDisabled={!ruleName.trim()}
                              clickAction={async () => {
                                await api.createFastPathRule({
                                  name: ruleName.trim(),
                                  source: ruleSource.trim() || '*',
                                  threadPattern: ruleThreadPat.trim() || '*',
                                  matchRegex: ruleRegex.trim() || null,
                                  action: ruleAction,
                                  targetWorkSessionId: ruleAction === 'route_worker' ? subWorkId || null : null,
                                  cooldownSeconds: ruleCooldown,
                                });
                                setRuleName('');
                                setRuleRegex('');
                                notify('已添加 Fast Path 规则');
                                await loadSystemTab();
                              }}
                            />
                          </HStack>
                        </VStack>
                      </Collapsible>

                      {fpRules.length > 0 && (
                        <VStack gap={1.5}>
                          {fpRules.map((r) => (
                            <HStack key={r.id} justify="between" align="center" wrap="wrap" gap={2}>
                              <Switch
                                label={`${r.name} [${r.action} · ${r.source}/${r.threadPattern}${r.cooldownSeconds ? ` · ${r.cooldownSeconds}s` : ''}]`}
                                size="sm"
                                value={Boolean(r.enabled)}
                                changeAction={async (checked) => {
                                  await api.toggleFastPathRule(r.id, checked);
                                  await loadSystemTab();
                                }}
                              />
                              <Button
                                label="删除"
                                variant="ghost"
                                size="sm"
                                clickAction={async () => {
                                  await api.deleteFastPathRule(r.id);
                                  await loadSystemTab();
                                }}
                              />
                            </HStack>
                          ))}
                        </VStack>
                      )}

                      <Divider />

                      <Collapsible
                        defaultIsOpen={false}
                        trigger={
                          <Text weight="semibold" size="sm">
                            模拟发送 Trigger 调试路由（POST /api/events/trigger）
                          </Text>
                        }
                      >
                        <VStack gap={2} paddingBlockStart={2}>
                          <Grid columns={2} gap={2}>
                            <TextInput label="source" size="sm" value={trigSource} onChange={setTrigSource} placeholder="github" />
                            <TextInput label="threadKey" size="sm" value={trigThreadKey} onChange={setTrigThreadKey} placeholder="pr:42" />
                          </Grid>
                          <TextInput label="标题" size="sm" value={trigTitle} onChange={setTrigTitle} placeholder="CI test failed on main" />
                          <TextArea label="事件正文" rows={2} value={trigContent} onChange={setTrigContent} placeholder="粘贴日志摘要或外部消息内容…" />
                          <HStack justify="end">
                            <Button
                              label="投递测试事件"
                              variant="secondary"
                              size="sm"
                              isDisabled={!trigSource.trim() || !trigThreadKey.trim()}
                              clickAction={async () => {
                                const res = await api.ingestTriggerEvent({
                                  source: trigSource.trim(),
                                  threadKey: trigThreadKey.trim(),
                                  title: trigTitle.trim(),
                                  content: trigContent,
                                });
                                notify(`路由结果：${res.deduped ? 'deduped' : res.event?.route}（${res.event?.reason || 'ok'}）`);
                                setTrigContent('');
                                await loadSystemTab();
                              }}
                            />
                          </HStack>
                        </VStack>
                      </Collapsible>

                      {fpEvents.length > 0 && (
                        <VStack gap={1.5}>
                          <Text type="label" size="xsm" color="secondary">
                            最近触发路由流水
                          </Text>
                          {fpEvents.slice(0, 8).map((ev) => (
                            <Card key={ev.id} padding={2} variant="muted">
                              <HStack justify="between" align="center" wrap="wrap" gap={1.5}>
                                <HStack gap={1.5} align="center">
                                  <Badge
                                    variant={
                                      ev.route === 'fast_path_worker'
                                        ? 'success'
                                        : ev.route === 'filtered_noise' || ev.route === 'deduped'
                                          ? 'neutral'
                                          : 'info'
                                    }
                                    label={ev.route}
                                  />
                                  <Text type="code" size="xsm">
                                    {ev.source}:{ev.threadKey}
                                  </Text>
                                </HStack>
                                <Text type="supporting" size="xsm" color="secondary">
                                  {formatTime(ev.createdAt)}
                                </Text>
                              </HStack>
                              <Text type="supporting" size="xsm" color="secondary">
                                {ev.reason || ev.title || ev.content?.slice(0, 80)}
                              </Text>
                            </Card>
                          ))}
                        </VStack>
                      )}
                    </VStack>
                  </Card>

                  <Card padding={4}>
                    <VStack gap={2}>
                      <HStack justify="between" align="center">
                        <Heading level={4}>macOS 开机常驻（LaunchAgent）</Heading>
                        <Badge variant={launchd?.installed ? 'success' : 'neutral'} label={launchd?.installed ? '已安装' : '未安装'} />
                      </HStack>
                      {launchd?.plistPath && (
                        <Text type="code" size="xsm" color="secondary">
                          {launchd.plistPath}
                        </Text>
                      )}
                      <HStack gap={2}>
                        <Button
                          label="安装常驻服务"
                          variant="secondary"
                          size="sm"
                          clickAction={async () => {
                            await api.installLaunchd();
                            notify('已安装 LaunchAgent');
                            await loadSystemTab();
                          }}
                        />
                        <Button
                          label="卸载"
                          variant="ghost"
                          size="sm"
                          clickAction={async () => {
                            await api.uninstallLaunchd();
                            notify('已卸载 LaunchAgent');
                            await loadSystemTab();
                          }}
                        />
                      </HStack>
                    </VStack>
                  </Card>

                  <Card padding={4}>
                    <VStack gap={3}>
                      <Heading level={4}>例行调度（Routines）</Heading>
                      {routines.map((rt) => (
                        <HStack key={rt.id} justify="between" align="center" wrap="wrap" gap={2}>
                          <Switch
                            label={`${rt.name}（${rt.scheduleKind ? `${rt.scheduleKind}${rt.scheduleValue ? ` ${rt.scheduleValue}` : ''}` : rt.schedule || rt.cronExpr || '定时'}）`}
                            size="sm"
                            value={Boolean(rt.enabled)}
                            changeAction={async (checked) => {
                              await api.toggleRoutine(rt.id, checked);
                              await loadSystemTab();
                            }}
                          />
                          <Button
                            label="立即执行"
                            variant="ghost"
                            size="sm"
                            clickAction={async () => {
                              await api.runRoutineNow(rt.id);
                              notify(`已触发 ${rt.name}`);
                              await loadSystemTab();
                            }}
                          />
                        </HStack>
                      ))}
                    </VStack>
                  </Card>

                  <Card padding={4}>
                    <VStack gap={3}>
                      <HStack justify="between" align="center">
                        <Heading level={4}>SQLite 一致性快照备份</Heading>
                        <Button
                          label="立即备份"
                          variant="primary"
                          size="sm"
                          clickAction={async () => {
                            const res = await api.createBackup('manual');
                            notify(`已备份：${res.backup.filename}`);
                            await loadSystemTab();
                          }}
                        />
                      </HStack>
                      {backups.slice(0, 10).map((b) => (
                        <HStack key={b.filename} justify="between" align="center" wrap="wrap" gap={2}>
                          <VStack gap={0.5}>
                            <Text type="code" size="xsm">
                              {b.filename}
                            </Text>
                            <Text type="supporting" size="xsm" color="secondary">
                              {formatBytes(b.sizeBytes)} · {formatTime(b.createdAt)}
                            </Text>
                          </VStack>
                          <HStack gap={1}>
                            <Button
                              label="校验"
                              variant="ghost"
                              size="sm"
                              clickAction={async () => {
                                const res = await api.verifyBackup(b.filename);
                                const ok = res?.verification?.ok ?? res?.ok ?? false;
                                notify(
                                  ok ? `校验通过：${b.filename}` : `校验失败：${res?.verification?.detail || b.filename}`,
                                  !ok
                                );
                              }}
                            />
                            <Button
                              label="恢复"
                              variant="destructive"
                              size="sm"
                              clickAction={async () => {
                                if (!window.confirm(`确认恢复快照 ${b.filename}？`)) return;
                                await api.restoreBackup(b.filename);
                                notify('快照已恢复并进入安全暂停态');
                                await props.onRefreshGlobal();
                              }}
                            />
                          </HStack>
                        </HStack>
                      ))}
                    </VStack>
                  </Card>
                </VStack>
              )}
            </VStack>
          </LayoutContent>
        }
      />
    </Drawer>
  );
}
