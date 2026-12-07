/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { HStack } from '@astryxdesign/core/HStack';
import { Section } from '@astryxdesign/core/Section';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { Heading, Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { Flag, RefreshCw, Play, Zap, RotateCcw } from 'lucide-react';
import type { TrialStatusResponse } from '../api';
import { formatTime, pct } from '../utils';

export interface LabViewProps {
  day0Data: any | null;
  trialStatus: TrialStatusResponse;
  isMockCompanion: boolean;
  overview: any | null;
  tracesData: any | null;
  wakeEvents: any[];
  patchCache: Record<string, string>;
  onSealDay0: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onRunSuite: (suite: string) => Promise<void>;
  onRunMemoryRsi: (newEvidence: boolean) => Promise<void>;
  onLoadPatch: (expId: string) => Promise<void>;
  onFinishTrial: (expId: string, action: 'promote' | 'revert_inconclusive' | 'rollback') => Promise<void>;
  onPromoteExperiment: (expId: string) => Promise<void>;
  onRollbackExperiment: (expId: string) => Promise<void>;
  onEmergencyRollback: () => Promise<void>;
  onCancelWakeEvent: (id: string) => Promise<void>;
}

const VERDICT_VARIANT: Record<string, 'success' | 'warning' | 'error' | 'neutral'> = {
  improved: 'success',
  no_gain: 'neutral',
  regressed: 'error',
  inconclusive: 'warning',
};

const DECISION_LABELS: Record<string, string> = {
  promoted: 'Stable · 已转正',
  live_trial: 'Trial · 试运行中',
  inconclusive_reverted: '证据不足 · 已退回',
  rolled_back: '已回滚',
  candidate_pending: 'Candidate · 待晋升',
  cooldown_tombstone: '冷却墓碑',
  rejected: '已拦截',
  recorded: '基线已归档',
  baseline_recorded: '消融基线已记录',
};

function fmtTok(m: any): string {
  const val = m?.avgTokens ?? m?.contextTokens;
  return val === undefined || val === null || Number.isNaN(Number(val)) ? '无数据' : `${Number(val).toFixed(0)} tok`;
}

function ReplayMetricsTable({ summary }: { summary: any }) {
  if (!summary || typeof summary !== 'object') return null;
  const splits = ['dev', 'frozen_regression', 'held_out'].filter((k) => summary[k]?.baseline && summary[k]?.candidate);
  if (splits.length > 0) {
    return (
      <div style={{ overflowX: 'auto' }}>
        <table className="pa-table">
          <thead>
            <tr>
              <th>切分</th>
              <th>Recall@K (基线 → 候选)</th>
              <th>MRR</th>
              <th>旧错复生率</th>
              <th>平均 Token</th>
              <th>判定</th>
            </tr>
          </thead>
          <tbody>
            {splits.map((sp) => {
              const { baseline: b, candidate: c, verdict } = summary[sp];
              return (
                <tr key={sp}>
                  <td>
                    <Text type="code" size="xsm">
                      {sp}
                    </Text>
                  </td>
                  <td>
                    {pct(b.recallAtK)} → <strong>{pct(c.recallAtK)}</strong>
                  </td>
                  <td>
                    {pct(b.mrr)} → <strong>{pct(c.mrr)}</strong>
                  </td>
                  <td>
                    {pct(b.revokedResurrectionRate)} → <strong>{pct(c.revokedResurrectionRate)}</strong>
                  </td>
                  <td>
                    {fmtTok(b)} → {fmtTok(c)}
                  </td>
                  <td>
                    <Badge variant={VERDICT_VARIANT[verdict] || 'neutral'} label={verdict || '—'} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  const arms = summary.byArm || summary.arms || summary.variants;
  if (arms && typeof arms === 'object') {
    return (
      <div style={{ overflowX: 'auto' }}>
        <table className="pa-table">
          <thead>
            <tr>
              <th>对照臂 (Arm)</th>
              <th>观测指标</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(arms).map(([arm, m]: [string, any]) => (
              <tr key={arm}>
                <td>
                  <Text type="code" size="xsm">
                    {arm}
                  </Text>
                </td>
                <td>
                  {m.recallAtK !== undefined
                    ? `Recall@K ${pct(m.recallAtK)} · 复生率 ${pct(m.revokedResurrectionRate)}`
                    : m.taskSuccessRate !== undefined
                      ? `成功率 ${pct(m.taskSuccessRate)} · 均步数 ${Number(m.avgSteps ?? 0).toFixed(1)}${m.avgTokens !== undefined ? ` · 均 Token ${Number(m.avgTokens).toFixed(0)}` : ''}`
                      : JSON.stringify(m).slice(0, 120)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return <CodeBlock code={JSON.stringify(summary, null, 2)} language="json" maxHeight={200} />;
}

export function LabView(props: LabViewProps) {
  const [newEvidence, setNewEvidence] = useState(false);
  const [provTab, setProvTab] = useState('turns');

  const { overview, trialStatus, day0Data, tracesData, wakeEvents } = props;
  const fg = overview?.budget?.foregroundPool || {};
  const bg = overview?.budget?.researchPool || {};
  const probe = overview?.sandboxProbe || overview?.sandbox;
  const ledger: any[] = overview?.records || overview?.ledger || [];
  const snap = day0Data?.snapshot;

  return (
    <div className="pa-scroll-page">
      <Section variant="transparent" maxWidth={1080} padding={0} style={{ marginInline: 'auto' } as any}>
        <VStack gap={5}>
          <HStack justify="between" align="end" wrap="wrap" gap={3}>
            <VStack gap={1}>
              <Text type="supporting" size="xsm" color="secondary">
                CONTROLLED SELF-EVOLUTION · RSI LAB v0.2.1
              </Text>
              <Heading level={2}>自进化实验室</Heading>
              <Text color="secondary" size="sm">
                日常零成本留痕 · Day 0 成长起点快照 · 免重启 Skills · src/agent/** 单槽 Trial 试运行。
              </Text>
            </VStack>
            <HStack gap={2} wrap="wrap">
              <Button
                label="封存 Day 0 快照"
                variant="secondary"
                size="sm"
                icon={<Flag size={14} />}
                clickAction={props.onSealDay0}
              />
              <Button
                label="刷新"
                variant="ghost"
                size="sm"
                icon={<RefreshCw size={14} />}
                clickAction={props.onRefresh}
              />
            </HStack>
          </HStack>

          {trialStatus.unavailable ? (
            <Banner
              status="error"
              title="Kernel 紧急状态接口暂不可达"
              description={`${trialStatus.error || '连接异常'} · 紧急回滚通道保持可用`}
              endContent={
                <Button
                  label="尝试 Kernel 紧急回滚"
                  variant="destructive"
                  size="sm"
                  icon={<RotateCcw size={13} />}
                  clickAction={props.onEmergencyRollback}
                />
              }
            />
          ) : trialStatus.activeTrial ? (
            <Banner
              status="warning"
              title={`单槽代码 Trial 试运行中：${trialStatus.activeTrial}`}
              description={
                trialStatus.requiresRestart
                  ? '源码已写入磁盘，重启本机服务后载入内存运行（未重启前禁止转正）'
                  : '运行期连续 2 次候选代码异常将自动回滚至原基线'
              }
              endContent={
                <HStack gap={2}>
                  <Button
                    label="证据不足退回"
                    variant="secondary"
                    size="sm"
                    clickAction={() => props.onFinishTrial(trialStatus.activeTrial!, 'revert_inconclusive')}
                  />
                  <Button
                    label="Kernel 紧急回滚"
                    variant="destructive"
                    size="sm"
                    clickAction={props.onEmergencyRollback}
                  />
                </HStack>
              }
            />
          ) : trialStatus.rolledBackNeedsRestart ? (
            <Banner
              status="info"
              title="代码 Trial 已回滚至原基线（待重启生效）"
              description="磁盘源码已还原，重启服务后内存将恢复运行原版代码。"
            />
          ) : null}

          <Banner
            status={snap?.createdAt ? 'success' : 'info'}
            title={
              snap?.createdAt
                ? `Day 0 成长起点快照已封存（${Object.keys(snap.files || {}).length} 份文件 + SQLite 基线）`
                : 'Day 0 成长起点快照尚未封存'
            }
            description={
              snap?.createdAt
                ? `创建于 ${formatTime(snap.createdAt)} · ${snap.mock || snap.isMock ? 'Mock 桩快照' : '真实模型基线'}`
                : props.isMockCompanion
                  ? '当前为 Mock 模式，接入真实模型后即可封存正式 Day 0 基线。'
                  : '已接通真实模型，可随时点击右上角封存 Day 0 起点快照。'
            }
          />

          <Grid columns={{ minWidth: 210 }} gap={3}>
            <Card padding={4}>
              <VStack gap={1}>
                <Text type="supporting" size="xsm" color="secondary">
                  前台对话日预算
                </Text>
                <Text size="xl" weight="semibold" hasTabularNumbers>
                  ${Number(fg.settledUsd ?? fg.spentUsd ?? 0).toFixed(4)} / ${Number(fg.dailyLimitUsd ?? 2).toFixed(2)}
                </Text>
                <Text type="supporting" size="xsm" color="secondary">
                  缓存命中率 {pct(fg.promptCacheHitRate ?? fg.cacheHitRate)}
                </Text>
              </VStack>
            </Card>
            <Card padding={4}>
              <VStack gap={1}>
                <Text type="supporting" size="xsm" color="secondary">
                  后台研究与探索日预算
                </Text>
                <Text size="xl" weight="semibold" hasTabularNumbers>
                  ${Number(bg.settledUsd ?? bg.spentUsd ?? 0).toFixed(4)} / ${Number(bg.dailyLimitUsd ?? 0.2).toFixed(2)}
                </Text>
                <Text type="supporting" size="xsm" color="secondary">
                  缓存命中率 {pct(bg.promptCacheHitRate ?? bg.cacheHitRate)}
                </Text>
              </VStack>
            </Card>
            <Card padding={4}>
              <VStack gap={1}>
                <Text type="supporting" size="xsm" color="secondary">
                  macOS Seatbelt 沙箱探针
                </Text>
                <HStack gap={2} align="center">
                  <Badge variant={probe?.passed ? 'success' : 'warning'} label={probe?.passed ? '已通过' : '未激活/受限'} />
                </HStack>
                <Text type="supporting" size="xsm" color="secondary">
                  {probe?.passed ? `${(probe.probes || []).length} 项正负探针全绿` : probe?.reason || '等待校验'}
                </Text>
              </VStack>
            </Card>
            <Card padding={4}>
              <VStack gap={1}>
                <Text type="supporting" size="xsm" color="secondary">
                  演化账本与推理留痕
                </Text>
                <Text size="xl" weight="semibold" hasTabularNumbers>
                  {ledger.length} 实验 · {(tracesData?.turnTraces || []).length} 留痕
                </Text>
                <Text type="supporting" size="xsm" color="secondary">
                  全链路可回溯、可回滚
                </Text>
              </VStack>
            </Card>
          </Grid>

          <Grid columns={{ minWidth: 320 }} gap={4}>
            <Card padding={4}>
              <VStack gap={3}>
                <HStack justify="between" align="center">
                  <Heading level={4}>Slice 06 四维消融套件</Heading>
                  <Badge variant="neutral" label="按需抽检" />
                </HStack>
                <Text size="sm" color="secondary">
                  手动验证个性化防复生、跨任务迁移、元认知诚实度与人格零退化，平时不自动空转烧钱。
                </Text>
                <HStack gap={1.5} wrap="wrap">
                  <Button
                    label="运行全部四组"
                    variant="primary"
                    size="sm"
                    icon={<Play size={13} />}
                    clickAction={() => props.onRunSuite('all')}
                  />
                  {[
                    ['personalization', '个性化'],
                    ['capability_transfer', '迁移'],
                    ['metacognition', '诚实度'],
                    ['persona_regression', '人格'],
                  ].map(([k, lbl]) => (
                    <Button key={k} label={lbl} variant="secondary" size="sm" clickAction={() => props.onRunSuite(k)} />
                  ))}
                </HStack>
              </VStack>
            </Card>

            <Card padding={4}>
              <VStack gap={3}>
                <HStack justify="between" align="center">
                  <Heading level={4}>L3 引擎源码自演化</Heading>
                  <Badge variant="info" label="单槽 Trial 保护" />
                </HStack>
                <Text size="sm" color="secondary">
                  在物理隔离副本中验证 memory.ts 中文检索改进与 src/agent/** 补丁，宿主硬指标裁决。
                </Text>
                <HStack gap={3} align="center" wrap="wrap">
                  <Button
                    label="运行 memory.ts 检索实验"
                    variant="primary"
                    size="sm"
                    icon={<Zap size={13} />}
                    clickAction={() => props.onRunMemoryRsi(newEvidence)}
                  />
                  <CheckboxInput label="附带新证据（豁免冷却）" size="sm" value={newEvidence} onChange={setNewEvidence} />
                </HStack>
              </VStack>
            </Card>
          </Grid>

          <VStack gap={3}>
            <Heading level={3}>演化账本（Evolution Ledger）</Heading>
            {ledger.length === 0 ? (
              <EmptyState
                title="尚无消融评测或代码实验记录"
                description="平时无需烧钱跑评测，靠日常对话顺路记账；需要时可点击上方触发四维消融或 L3 代码实验。"
              />
            ) : (
              ledger.map((rec) => {
                const isCodeExp = rec.kind !== 'ablation_suite';
                const cachedDiff = props.patchCache[rec.id];
                return (
                  <Card key={rec.id} padding={4}>
                    <VStack gap={3}>
                      <HStack justify="between" align="center" wrap="wrap" gap={2}>
                        <HStack gap={2} align="center">
                          <Badge
                            variant={rec.decision === 'live_trial' ? 'warning' : isCodeExp ? 'info' : 'neutral'}
                            label={rec.decision === 'live_trial' ? 'Trial 试运行' : isCodeExp ? 'L3 代码实验' : 'Slice 06 消融'}
                          />
                          <Heading level={5}>{rec.targetModule || rec.id}</Heading>
                        </HStack>
                        <HStack gap={1.5}>
                          <Badge variant={VERDICT_VARIANT[rec.verdict] || 'neutral'} label={rec.verdict || 'inconclusive'} />
                          <Badge variant="neutral" label={DECISION_LABELS[rec.decision] || rec.decision} />
                        </HStack>
                      </HStack>

                      {rec.hypothesis && (
                        <Text size="sm">
                          <strong>假设：</strong>
                          {rec.hypothesis}
                        </Text>
                      )}

                      <HStack gap={3} wrap="wrap">
                        <Text type="supporting" size="xsm" color="secondary">
                          ID: {rec.id}
                        </Text>
                        {rec.baselineHash && (
                          <Text type="supporting" size="xsm" color="secondary">
                            基线: {rec.baselineHash.slice(0, 10)}
                          </Text>
                        )}
                        <Text type="supporting" size="xsm" color="secondary">
                          {formatTime(rec.createdAt)}
                        </Text>
                      </HStack>

                      {rec.replaySummary && Object.keys(rec.replaySummary).length > 0 && (
                        <ReplayMetricsTable summary={rec.replaySummary} />
                      )}

                      {cachedDiff !== undefined && (
                        <CodeBlock code={cachedDiff || '# 无 diff 内容'} language="typescript" isDiff maxHeight={260} />
                      )}

                      <HStack gap={2} wrap="wrap">
                        {rec.candidatePatchPath && cachedDiff === undefined && (
                          <Button
                            label="查看归档补丁 Diff"
                            variant="secondary"
                            size="sm"
                            clickAction={() => props.onLoadPatch(rec.id)}
                          />
                        )}
                        {isCodeExp && rec.decision === 'live_trial' && (
                          <>
                            <Button
                              label="确认转正为 Stable"
                              variant="primary"
                              size="sm"
                              clickAction={() => props.onFinishTrial(rec.id, 'promote')}
                            />
                            <Button
                              label="证据不足退回"
                              variant="secondary"
                              size="sm"
                              clickAction={() => props.onFinishTrial(rec.id, 'revert_inconclusive')}
                            />
                            <Button
                              label="立即回滚"
                              variant="destructive"
                              size="sm"
                              clickAction={() => props.onFinishTrial(rec.id, 'rollback')}
                            />
                          </>
                        )}
                        {isCodeExp && rec.decision === 'candidate_pending' && rec.verdict === 'improved' && (
                          <Button
                            label="批准并应用补丁"
                            variant="primary"
                            size="sm"
                            clickAction={() => props.onPromoteExperiment(rec.id)}
                          />
                        )}
                        {isCodeExp && rec.decision === 'promoted' && (
                          <Button
                            label="一键回滚至原基线"
                            variant="destructive"
                            size="sm"
                            clickAction={() => props.onRollbackExperiment(rec.id)}
                          />
                        )}
                      </HStack>
                    </VStack>
                  </Card>
                );
              })
            )}
          </VStack>

          <Card padding={4}>
            <VStack gap={3}>
              <HStack justify="between" align="center" wrap="wrap" gap={2}>
                <Heading level={4}>全链路留痕检视器</Heading>
                <TabList value={provTab} onChange={setProvTab} size="sm">
                  <Tab value="turns" label="推理轨迹" />
                  <Tab value="feedback" label="反馈归因" />
                  <Tab value="wake_queue" label="自设闹钟" />
                  <Tab value="wakes" label="唤醒决策" />
                  <Tab value="audit" label="内核审计" />
                </TabList>
              </HStack>

              {provTab === 'turns' && (
                <VStack gap={2}>
                  {(tracesData?.turnTraces || []).length === 0 ? (
                    <Text type="supporting" color="secondary">
                      暂无推理留痕。
                    </Text>
                  ) : (
                    (tracesData?.turnTraces || []).slice(0, 30).map((t: any) => (
                      <Card key={t.id} padding={3} variant="muted">
                        <VStack gap={1}>
                          <HStack justify="between" wrap="wrap" gap={2}>
                            <HStack gap={1.5} align="center">
                              <Badge variant="info" label={t.roleSlot} />
                              <Text weight="semibold" size="sm">
                                {t.provider} / {t.model}
                              </Text>
                              <Badge variant="neutral" label={String(t.metadata?.pool ?? t.pool ?? '无数据')} />
                            </HStack>
                            <Text type="supporting" size="xsm" color="secondary" hasTabularNumbers>
                              {Number(t.latencyMs ?? 0)}ms · ${Number(t.costUsd ?? 0).toFixed(5)} · {formatTime(t.createdAt)}
                            </Text>
                          </HStack>
                          <Text type="supporting" size="xsm" color="secondary">
                            Token: in {t.inputTokens} (cached {t.cachedTokens}) / out {t.outputTokens}
                            {t.outcomeSignal && t.outcomeSignal !== 'normal' ? ` · 信号: ${t.outcomeSignal}` : ''}
                          </Text>
                        </VStack>
                      </Card>
                    ))
                  )}
                </VStack>
              )}

              {provTab === 'feedback' && (
                <VStack gap={2}>
                  {(tracesData?.feedbackEvents || []).length === 0 ? (
                    <Text type="supporting" color="secondary">
                      暂无反馈归因记录（正常观点分歧不会被误记为纠错）。
                    </Text>
                  ) : (
                    (tracesData?.feedbackEvents || []).map((f: any) => (
                      <Card key={f.id} padding={3} variant="muted">
                        <HStack justify="between" align="center">
                          <Badge
                            variant={f.kind === 'positive_adoption' ? 'success' : f.kind === 'disagreement' ? 'neutral' : 'warning'}
                            label={f.kind}
                          />
                          <Text type="supporting" size="xsm" color="secondary">
                            {formatTime(f.createdAt)}
                          </Text>
                        </HStack>
                        <Text size="sm">{f.evidence}</Text>
                      </Card>
                    ))
                  )}
                </VStack>
              )}

              {provTab === 'wake_queue' && (
                <VStack gap={2}>
                  {wakeEvents.length === 0 ? (
                    <Text type="supporting" color="secondary">
                      当前无自设延时唤醒闹钟。
                    </Text>
                  ) : (
                    wakeEvents.map((ev: any) => (
                      <Card key={ev.id} padding={3} variant="muted">
                        <HStack justify="between" align="center" wrap="wrap" gap={2}>
                          <VStack gap={0.5}>
                            <HStack gap={1.5} align="center">
                              <Badge variant="info" label={ev.kind} />
                              <Badge variant={ev.status === 'pending' ? 'warning' : 'neutral'} label={ev.status} />
                              <Text weight="medium" size="sm">
                                {ev.reason}
                              </Text>
                            </HStack>
                            <Text type="supporting" size="xsm" color="secondary">
                              触发时间：{formatTime(ev.dueAt)}
                            </Text>
                          </VStack>
                          {ev.status === 'pending' && (
                            <Button
                              label="取消闹钟"
                              variant="ghost"
                              size="sm"
                              clickAction={() => props.onCancelWakeEvent(ev.id)}
                            />
                          )}
                        </HStack>
                      </Card>
                    ))
                  )}
                </VStack>
              )}

              {provTab === 'wakes' && (
                <VStack gap={2}>
                  {(tracesData?.wakeTraces || []).length === 0 ? (
                    <Text type="supporting" color="secondary">
                      暂无历史唤醒记录。
                    </Text>
                  ) : (
                    (tracesData?.wakeTraces || []).slice(0, 30).map((w: any) => (
                      <Card key={w.id} padding={3} variant="muted">
                        <HStack justify="between" wrap="wrap" gap={2}>
                          <HStack gap={1.5}>
                            <Badge variant="neutral" label={w.wakeKind} />
                            <Badge variant={w.decision === 'silent' ? 'neutral' : 'success'} label={w.decision} />
                            <Text size="sm">{w.reason}</Text>
                          </HStack>
                          <Text type="supporting" size="xsm" color="secondary">
                            ${Number(w.costUsd ?? 0).toFixed(5)} · {formatTime(w.createdAt)}
                          </Text>
                        </HStack>
                      </Card>
                    ))
                  )}
                </VStack>
              )}

              {provTab === 'audit' && (
                <VStack gap={2}>
                  {(tracesData?.auditEvents || []).slice(0, 40).map((a: any) => (
                    <Card key={a.id} padding={3} variant="muted">
                      <HStack justify="between" wrap="wrap" gap={2}>
                        <HStack gap={1.5}>
                          <Badge variant="neutral" label={a.actor} />
                          <Text type="code" size="xsm">
                            {a.eventType}
                          </Text>
                        </HStack>
                        <Text type="supporting" size="xsm" color="secondary">
                          {formatTime(a.createdAt)}
                        </Text>
                      </HStack>
                    </Card>
                  ))}
                </VStack>
              )}
            </VStack>
          </Card>
        </VStack>
      </Section>
    </div>
  );
}
