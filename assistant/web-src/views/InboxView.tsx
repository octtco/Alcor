/* eslint-disable @typescript-eslint/no-explicit-any */
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { HStack } from '@astryxdesign/core/HStack';
import { Section } from '@astryxdesign/core/Section';
import { Heading, Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { ShieldCheck, GitPullRequestArrow } from 'lucide-react';
import { formatTime } from '../utils';

export interface InboxViewProps {
  approvals: any[];
  sandboxDeliveries: any[];
  pendingIdentityByApprovalId: Record<string, any>;
  onApprove: (id: string) => Promise<void>;
  onReject: (id: string) => Promise<void>;
  onResolveUnknown: (id: string, outcome: 'completed' | 'failed') => Promise<void>;
  onResolveIdentityProposal: (revId: string, decision: 'approve' | 'reject') => Promise<void>;
  onPromoteExperiment: (expId: string) => Promise<void>;
  onApplyDelivery: (id: string) => Promise<void>;
  onDiscardDelivery: (id: string, resetSandbox?: boolean) => Promise<void>;
  onRetryInbox: () => Promise<void>;
}

export function InboxView(props: InboxViewProps) {
  return (
    <div className="pa-scroll-page">
      <Section variant="transparent" maxWidth={820} padding={0} style={{ marginInline: 'auto' } as any}>
        <VStack gap={5}>
          <VStack gap={1}>
            <Text type="supporting" size="xsm" color="secondary">
              CRYPTOGRAPHICALLY BOUND APPROVALS
            </Text>
            <Heading level={2}>待拍板（Inbox）</Heading>
            <Text color="secondary" size="sm">
              在自由研究档下日常认知与单槽 Trial 均自动放行；仅审慎/均衡档提案、高危宿主机命令及未知外部结果会在此等待你确认。
            </Text>
          </VStack>

          {props.approvals.length === 0 && props.sandboxDeliveries.length === 0 ? (
            <EmptyState
              icon={<ShieldCheck size={28} />}
              title="暂无待拍板事项"
              description="当前没有阻塞中的高风险审批、沙箱出境 Diff 交付或未决外部状态。"
            />
          ) : (
            <VStack gap={4}>
              {props.sandboxDeliveries.length > 0 && (
                <VStack gap={3}>
                  <HStack gap={2} align="center">
                    <GitPullRequestArrow size={16} />
                    <Heading level={4}>沙箱出境文件交付（Diff 海关）</Heading>
                    <Badge variant="warning" label={props.sandboxDeliveries.length} />
                  </HStack>
                  {props.sandboxDeliveries.map((deliv) => (
                    <Card key={deliv.id} padding={4} elevation="low">
                      <VStack gap={3}>
                        <HStack justify="between" align="center" wrap="wrap" gap={2}>
                          <HStack gap={2} align="center">
                            <Badge variant="info" label={deliv.strategy || 'isolated_copy'} />
                            <Heading level={5}>
                              {deliv.summary || `沙箱变更交付（${(deliv.changedFiles || []).length} 个文件）`}
                            </Heading>
                          </HStack>
                          <Text type="supporting" size="xsm" color="secondary">
                            {formatTime(deliv.createdAt)}
                          </Text>
                        </HStack>
                        <Text type="code" size="xsm" color="secondary">
                          目标仓库：{deliv.targetRepoPath}
                        </Text>
                        {(deliv.changedFiles || []).length > 0 && (
                          <Text type="code" size="xsm" color="secondary">
                            变更文件：{deliv.changedFiles.join(' · ')}
                          </Text>
                        )}
                        <CodeBlock code={String(deliv.diffText || '')} language="diff" isDiff maxHeight={260} />
                        <HStack gap={2} wrap="wrap">
                          <Button
                            label="应用到宿主机仓库（自动备份）"
                            variant="primary"
                            size="sm"
                            clickAction={() => props.onApplyDelivery(deliv.id)}
                          />
                          <Button
                            label="丢弃"
                            variant="secondary"
                            size="sm"
                            clickAction={() => props.onDiscardDelivery(deliv.id, false)}
                          />
                          <Button
                            label="丢弃并重置沙箱"
                            variant="destructive"
                            size="sm"
                            clickAction={() => props.onDiscardDelivery(deliv.id, true)}
                          />
                        </HStack>
                      </VStack>
                    </Card>
                  ))}
                </VStack>
              )}

              {props.approvals.length > 0 && (
                <VStack gap={3}>
                  {props.approvals.map((apr) => {
                const docKey = apr.details?.docKey;
                const expId = apr.details?.experimentId;
                const identityRev = props.pendingIdentityByApprovalId[apr.id];
                const diffText = apr.details?.diff || apr.details?.diffText;

                return (
                  <Card key={apr.id} padding={4} elevation="low">
                    <VStack gap={3}>
                      <HStack justify="between" align="center" wrap="wrap" gap={2}>
                        <HStack gap={2} align="center">
                          <Badge variant="warning" label={apr.kind || 'approval'} />
                          <Heading level={5}>{apr.title || apr.toolName || apr.id}</Heading>
                        </HStack>
                        <Text type="supporting" size="xsm" color="secondary">
                          {formatTime(apr.createdAt)}
                        </Text>
                      </HStack>

                      {apr.bindingHash && (
                        <Text type="code" size="xsm" color="secondary">
                          SHA-256: {String(apr.bindingHash).slice(0, 20)}…
                        </Text>
                      )}

                      {apr.details?.nonSandboxWarning && (
                        <Banner status="warning" title="宿主机命令警告" description={String(apr.details.nonSandboxWarning)} />
                      )}

                      {diffText ? (
                        <CodeBlock code={String(diffText)} language="markdown" isDiff maxHeight={260} />
                      ) : (
                        <CodeBlock code={JSON.stringify(apr.details?.args ?? apr.details ?? {}, null, 2)} language="json" maxHeight={200} />
                      )}

                      <HStack gap={2} wrap="wrap">
                        {apr.kind === 'unknown_side_effect' ? (
                          <>
                            <Button
                              label="确认外部已生效"
                              variant="primary"
                              size="sm"
                              clickAction={() => props.onResolveUnknown(apr.id, 'completed')}
                            />
                            <Button
                              label="确认未生效"
                              variant="destructive"
                              size="sm"
                              clickAction={() => props.onResolveUnknown(apr.id, 'failed')}
                            />
                          </>
                        ) : docKey && identityRev ? (
                          <>
                            <Button
                              label={`批准写入 ${docKey} (v${identityRev.version})`}
                              variant="primary"
                              size="sm"
                              clickAction={() => props.onResolveIdentityProposal(identityRev.id, 'approve')}
                            />
                            <Button
                              label="拒绝提案"
                              variant="destructive"
                              size="sm"
                              clickAction={() => props.onResolveIdentityProposal(identityRev.id, 'reject')}
                            />
                          </>
                        ) : docKey || apr.toolName === 'identity_proposal' ? (
                          <HStack gap={2} align="center">
                            <Text size="sm" color="secondary">
                              身份提案详情暂未加载，已禁用通用审批以防落盘脱节。
                            </Text>
                            <Button label="重试加载" variant="secondary" size="sm" clickAction={props.onRetryInbox} />
                          </HStack>
                        ) : expId ? (
                          <>
                            <Button
                              label="批准晋升并应用补丁"
                              variant="primary"
                              size="sm"
                              clickAction={() => props.onPromoteExperiment(expId)}
                            />
                            <Button label="归档拒绝" variant="destructive" size="sm" clickAction={() => props.onReject(apr.id)} />
                          </>
                        ) : (
                          <>
                            <Button
                              label="批准执行（绑定哈希）"
                              variant="primary"
                              size="sm"
                              clickAction={() => props.onApprove(apr.id)}
                            />
                            <Button label="拒绝" variant="destructive" size="sm" clickAction={() => props.onReject(apr.id)} />
                          </>
                        )}
                      </HStack>
                    </VStack>
                    </Card>
                  );
                })}
                </VStack>
              )}
            </VStack>
          )}
        </VStack>
      </Section>
    </div>
  );
}
