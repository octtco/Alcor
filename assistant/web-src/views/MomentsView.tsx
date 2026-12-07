/* eslint-disable @typescript-eslint/no-explicit-any */
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { HStack } from '@astryxdesign/core/HStack';
import { Markdown } from '@astryxdesign/core/Markdown';
import { Section } from '@astryxdesign/core/Section';
import { Heading, Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { Sparkles, RefreshCw, GitBranch, FolderPlus } from 'lucide-react';
import { formatTime } from '../utils';

const CATEGORY_LABELS: Record<string, string> = {
  thought: '思考',
  whim: '灵感',
  discovery: '发现',
  follow_up: '跟进',
  lesson: '沉淀',
  reading: '阅读札记',
  care: '轻关怀',
  observation: '观察',
};

export interface MomentsViewProps {
  moments: any[];
  latestWakeTrace: any | null;
  onTriggerWake: (kind: 'free' | 'event') => Promise<void>;
  onReact: (id: string, reaction: string) => Promise<void>;
  onToSideChat: (id: string) => Promise<void>;
  onToSpace: (id: string) => Promise<void>;
}

export function MomentsView(props: MomentsViewProps) {
  const { moments, latestWakeTrace } = props;

  return (
    <div className="pa-scroll-page">
      <Section variant="transparent" maxWidth={860} padding={0} xstyle={undefined} style={{ marginInline: 'auto' } as any}>
        <VStack gap={5}>
          <HStack justify="between" align="end" wrap="wrap" gap={3}>
            <VStack gap={1}>
              <Text type="supporting" size="xsm" color="secondary">
                EXPLORATION RUN &amp; MOMENTS
              </Text>
              <Heading level={2}>她的动态</Heading>
              <Text color="secondary" size="sm">
                挂载网页阅读、书房深挖与自设闹钟工具的真实自主探索——允许安静留白，禁止伪造肉身经历。
              </Text>
            </VStack>
            <HStack gap={2} wrap="wrap">
              <Button
                label="触发自主探索"
                variant="primary"
                size="sm"
                icon={<Sparkles size={14} />}
                clickAction={() => props.onTriggerWake('free')}
              />
              <Button
                label="排空事件队列"
                variant="secondary"
                size="sm"
                icon={<RefreshCw size={14} />}
                clickAction={() => props.onTriggerWake('event')}
              />
            </HStack>
          </HStack>

          {latestWakeTrace && (
            <Banner
              status={latestWakeTrace.decision === 'silent' ? 'info' : 'success'}
              title={`最近唤醒决策：${latestWakeTrace.decision}（${latestWakeTrace.wakeKind}）`}
              description={`${latestWakeTrace.reason || '常规巡检'} · ${formatTime(latestWakeTrace.createdAt)} · $${Number(latestWakeTrace.costUsd ?? 0).toFixed(5)}`}
            />
          )}

          {moments.length === 0 ? (
            <EmptyState
              icon={<Sparkles size={28} />}
              title="此刻安静留白"
              description="没有真实研究进展、阅读札记或值得分享的想法时，她会选择保持安静，不硬凑水文。"
              actions={
                <Button
                  label="现在触发一次自主探索"
                  variant="secondary"
                  size="sm"
                  clickAction={() => props.onTriggerWake('free')}
                />
              }
            />
          ) : (
            <VStack gap={3}>
              {moments.map((m) => (
                <Card key={m.id} padding={4} elevation="low">
                  <VStack gap={3}>
                    <HStack justify="between" align="center" wrap="wrap" gap={2}>
                      <HStack gap={2} align="center">
                        <Badge variant="info" label={CATEGORY_LABELS[m.category] || m.category || '动态'} />
                        {m.originRefs?.length > 0 && (
                          <Text type="supporting" size="xsm" color="secondary">
                            来源留痕：{m.originRefs.length} 条
                          </Text>
                        )}
                      </HStack>
                      <Text type="supporting" size="xsm" color="secondary">
                        {formatTime(m.createdAt)}
                      </Text>
                    </HStack>

                    {m.title && <Heading level={4}>{m.title}</Heading>}
                    <Markdown>{m.content || ''}</Markdown>

                    <Divider />

                    <HStack justify="between" align="center" wrap="wrap" gap={2}>
                      <HStack gap={1.5} wrap="wrap">
                        {[
                          ['resonated', '共鸣'],
                          ['indifferent', '一般'],
                        ].map(([key, label]) => (
                          <Button
                            key={key}
                            label={m.reaction === key ? `✓ ${label}` : label}
                            variant={m.reaction === key ? 'primary' : 'ghost'}
                            size="sm"
                            clickAction={() => props.onReact(m.id, m.reaction === key ? 'none' : key)}
                          />
                        ))}
                      </HStack>
                      <HStack gap={1.5} wrap="wrap">
                        <Button
                          label="拉起支线聊"
                          variant="secondary"
                          size="sm"
                          icon={<GitBranch size={13} />}
                          clickAction={() => props.onToSideChat(m.id)}
                        />
                        <Button
                          label="转入空间"
                          variant="ghost"
                          size="sm"
                          icon={<FolderPlus size={13} />}
                          clickAction={() => props.onToSpace(m.id)}
                        />
                      </HStack>
                    </HStack>
                  </VStack>
                </Card>
              ))}
            </VStack>
          )}
        </VStack>
      </Section>
    </div>
  );
}
