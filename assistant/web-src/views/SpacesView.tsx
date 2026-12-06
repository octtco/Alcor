/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { ClickableCard } from '@astryxdesign/core/ClickableCard';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { HStack } from '@astryxdesign/core/HStack';
import { Markdown } from '@astryxdesign/core/Markdown';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { FolderGit2, Plus, Play, Pause, XCircle, BookOpen, Shield, RefreshCw, GitPullRequestArrow, RotateCcw } from 'lucide-react';
import { formatTime } from '../utils';

const SANDBOX_MODE_OPTS = [
  { value: 'isolated_copy', label: '沙箱边界：隔离副本（改完出 Diff 海关交付，推荐）' },
  { value: 'direct_write', label: '沙箱边界：绑定目录直写（仅限此目录）' },
  { value: 'read_only', label: '沙箱边界：仅只读参考' },
];

const SANDBOX_MODE_BADGE: Record<string, { label: string; variant: 'success' | 'warning' | 'info' }> = {
  isolated_copy: { label: '隔离副本 + Diff 海关', variant: 'info' },
  direct_write: { label: '绑定目录直写', variant: 'success' },
  read_only: { label: '仅只读参考', variant: 'warning' },
};

export interface SpacesViewProps {
  ownerTab: 'user' | 'agent';
  onOwnerTabChange: (owner: 'user' | 'agent') => void;
  spaces: any[];
  selectedSpaceId: string | null;
  selectedSpaceDetail: any | null;
  selectedSpaceSandbox: any | null;
  workSessions: any[];
  selectedWorkId: string | null;
  selectedWorkDetail: any | null;
  onSelectSpace: (id: string) => void;
  onSelectWork: (id: string) => void;
  onCreateSpace: (payload: Record<string, unknown>) => Promise<void>;
  onSaveBrief: (spaceId: string, briefMarkdown: string) => Promise<void>;
  onUpdateChecklist: (spaceId: string, checklist: any[]) => Promise<void>;
  onUpdateSpaceSandboxMode: (spaceId: string, sandboxMode: string) => Promise<void>;
  onRefreshSpaceSandbox: (spaceId: string) => Promise<void>;
  onProposeSpaceDiff: (spaceId: string, summary?: string) => Promise<void>;
  onResetSpaceSandbox: (spaceId: string) => Promise<void>;
  onApplySandboxDelivery: (deliveryId: string) => Promise<void>;
  onDiscardSandboxDelivery: (deliveryId: string, resetSandbox?: boolean) => Promise<void>;
  onSpawnWork: (payload: Record<string, unknown>) => Promise<void>;
  onControlWork: (id: string, action: string, note?: string) => Promise<void>;
}

export function SpacesView(props: SpacesViewProps) {
  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [repoPath, setRepoPath] = useState('');
  const [sandboxMode, setSandboxMode] = useState('isolated_copy');
  const [allowNet, setAllowNet] = useState(false);

  const [briefDraft, setBriefDraft] = useState('');
  const [newCheckItem, setNewCheckItem] = useState('');
  const [workTitle, setWorkTitle] = useState('');
  const [workGoal, setWorkGoal] = useState('');
  const [workProfile, setWorkProfile] = useState('coding');
  const [workUpdateNote, setWorkUpdateNote] = useState('');

  const space = props.selectedSpaceDetail?.space ?? null;
  useEffect(() => {
    setBriefDraft(space?.briefMarkdown ?? '');
  }, [space?.id, space?.briefMarkdown]);

  const checklist: Array<{ id?: string; label?: string; text?: string; done: boolean }> = Array.isArray(space?.checklist)
    ? space.checklist
    : [];

  return (
    <div className="pa-split-page">
      <aside className="pa-split-rail">
        <VStack gap={3}>
          <SegmentedControl
            label="空间归属"
            layout="fill"
            size="sm"
            value={props.ownerTab}
            onChange={(v) => props.onOwnerTabChange(v as 'user' | 'agent')}
          >
            <SegmentedControlItem value="user" label="我的空间" />
            <SegmentedControlItem value="agent" label="她的书房" />
          </SegmentedControl>

          <Card padding={3} variant="muted">
            <Collapsible
              defaultIsOpen={false}
              trigger={
                <HStack gap={1.5} align="center">
                  <Plus size={14} />
                  <Text weight="semibold" size="sm">
                    {props.ownerTab === 'agent' ? '为她新建研究课题' : '新建长期工程空间'}
                  </Text>
                </HStack>
              }
            >
              <VStack gap={2} paddingBlockStart={2}>
                <TextInput
                  label="名称"
                  isLabelHidden
                  size="sm"
                  value={title}
                  onChange={setTitle}
                  placeholder={props.ownerTab === 'agent' ? '研究课题名称…' : '项目空间名称…'}
                />
                <TextInput
                  label="副标题"
                  isLabelHidden
                  size="sm"
                  value={subtitle}
                  onChange={setSubtitle}
                  placeholder="当前关注的核心问题（可选）"
                />
                {props.ownerTab === 'user' && (
                  <>
                    <TextInput
                      label="绑定仓库路径"
                      isLabelHidden
                      size="sm"
                      value={repoPath}
                      onChange={setRepoPath}
                      placeholder="本地仓库绝对路径（可选）"
                    />
                    <Selector
                      label="沙箱边界"
                      isLabelHidden
                      size="sm"
                      value={sandboxMode}
                      onChange={(v) => setSandboxMode(v || 'isolated_copy')}
                      options={SANDBOX_MODE_OPTS}
                    />
                    <CheckboxInput
                      label="允许沙箱内联网"
                      size="sm"
                      value={allowNet}
                      onChange={setAllowNet}
                    />
                  </>
                )}
                <Button
                  label="创建"
                  variant="primary"
                  size="sm"
                  isDisabled={!title.trim()}
                  clickAction={async () => {
                    const effectiveAccess = sandboxMode === 'read_only' ? 'read_only' : 'read_write';
                    await props.onCreateSpace({
                      title: title.trim(),
                      subtitle: subtitle.trim(),
                      owner: props.ownerTab,
                      boundRepoPath: props.ownerTab === 'user' && repoPath.trim() ? repoPath.trim() : null,
                      accessMode: props.ownerTab === 'user' ? effectiveAccess : 'read_only',
                      sandboxMode: props.ownerTab === 'user' ? sandboxMode : 'read_only',
                      allowTestNetwork: props.ownerTab === 'user' ? allowNet : false,
                    });
                    setTitle('');
                    setSubtitle('');
                    setRepoPath('');
                  }}
                />
              </VStack>
            </Collapsible>
          </Card>

          <Text type="label" size="xsm" color="secondary">
            {props.ownerTab === 'agent' ? '她的书房课题（无数量上限）' : '我的长期空间'}
          </Text>

          {props.spaces.length === 0 ? (
            <Text type="supporting" size="xsm" color="secondary">
              {props.ownerTab === 'agent'
                ? '她还没有创建自己的研究课题，自主探索时会自动沉淀在这里。'
                : '尚未创建空间，点击上方新建。'}
            </Text>
          ) : (
            <VStack gap={2}>
              {props.spaces.map((sp) => (
                <ClickableCard
                  key={sp.id}
                  label={sp.title}
                  padding={3}
                  variant={sp.id === props.selectedSpaceId && !props.selectedWorkId ? 'blue' : 'default'}
                  onClick={() => props.onSelectSpace(sp.id)}
                >
                  <VStack gap={1}>
                    <HStack justify="between" align="center" gap={2}>
                      <Text weight="semibold" size="sm" maxLines={1}>
                        {sp.title}
                      </Text>
                      {sp.boundRepoPath && (
                        <Badge
                          variant={
                            SANDBOX_MODE_BADGE[sp.accessMode === 'read_only' ? 'read_only' : sp.sandboxMode || 'isolated_copy']
                              ?.variant || 'info'
                          }
                          label={
                            sp.accessMode === 'read_only' || sp.sandboxMode === 'read_only'
                              ? '只读'
                              : sp.sandboxMode === 'direct_write'
                                ? '直写'
                                : '隔离副本'
                          }
                        />
                      )}
                    </HStack>
                    {sp.subtitle && (
                      <Text type="supporting" size="xsm" color="secondary" maxLines={1}>
                        {sp.subtitle}
                      </Text>
                    )}
                  </VStack>
                </ClickableCard>
              ))}
            </VStack>
          )}

          <Divider />

          <HStack justify="between" align="center">
            <Text type="label" size="xsm" color="secondary">
              Work / Coding 会话
            </Text>
            <Button
              label="新任务"
              variant="ghost"
              size="sm"
              icon={<Plus size={13} />}
              onClick={() => {
                const t = window.prompt('输入独立任务标题：', '专项调研');
                if (!t?.trim()) return;
                const g = window.prompt('输入任务目标：', t.trim());
                if (!g?.trim()) return;
                void props.onSpawnWork({ title: t.trim(), goal: g.trim(), profile: 'general' });
              }}
            />
          </HStack>

          <VStack gap={1.5}>
            {props.workSessions.slice(0, 15).map((wk) => (
              <ClickableCard
                key={wk.id}
                label={wk.title}
                padding={2}
                variant={wk.id === props.selectedWorkId ? 'blue' : 'muted'}
                onClick={() => props.onSelectWork(wk.id)}
              >
                <HStack justify="between" align="center" gap={2}>
                  <Text size="xsm" weight="medium" maxLines={1}>
                    {wk.title}
                  </Text>
                  <Badge
                    variant={wk.status === 'completed' ? 'success' : wk.status === 'failed' ? 'error' : 'info'}
                    label={wk.status}
                  />
                </HStack>
              </ClickableCard>
            ))}
          </VStack>
        </VStack>
      </aside>

      <div className="pa-split-detail">
        {props.selectedWorkDetail?.session ? (
          <VStack gap={4} maxWidth={860}>
            <HStack justify="between" align="start" wrap="wrap" gap={3}>
              <VStack gap={1}>
                <HStack gap={2} align="center">
                  <Badge variant="info" label="Work / Coding 会话" />
                  <Badge
                    variant={props.selectedWorkDetail.session.status === 'completed' ? 'success' : 'neutral'}
                    label={props.selectedWorkDetail.session.status}
                  />
                </HStack>
                <Heading level={2}>{props.selectedWorkDetail.session.title}</Heading>
                <Text type="supporting" size="xsm" color="secondary">
                  锁定模型：{props.selectedWorkDetail.session.lockedProvider || 'companion'} /{' '}
                  {props.selectedWorkDetail.session.lockedModel || 'default'} · 更新于{' '}
                  {formatTime(props.selectedWorkDetail.session.updatedAt)}
                </Text>
              </VStack>
              <HStack gap={1.5} wrap="wrap">
                <Button
                  label="暂停"
                  size="sm"
                  variant="secondary"
                  icon={<Pause size={13} />}
                  clickAction={() => props.onControlWork(props.selectedWorkDetail.session.id, 'pause')}
                />
                <Button
                  label="继续"
                  size="sm"
                  variant="secondary"
                  icon={<Play size={13} />}
                  clickAction={() => props.onControlWork(props.selectedWorkDetail.session.id, 'resume')}
                />
                <Button
                  label="取消"
                  size="sm"
                  variant="destructive"
                  icon={<XCircle size={13} />}
                  clickAction={() => props.onControlWork(props.selectedWorkDetail.session.id, 'cancel')}
                />
              </HStack>
            </HStack>

            <Card padding={4}>
              <HStack gap={2} align="end">
                <div style={{ flex: 1 }}>
                  <TextInput
                    label="中途补充或调整要求"
                    value={workUpdateNote}
                    onChange={setWorkUpdateNote}
                    placeholder="输入新约束或补充方向…"
                  />
                </div>
                <Button
                  label="发送调整"
                  variant="primary"
                  size="md"
                  isDisabled={!workUpdateNote.trim()}
                  clickAction={async () => {
                    await props.onControlWork(props.selectedWorkDetail.session.id, 'update', workUpdateNote.trim());
                    setWorkUpdateNote('');
                  }}
                />
              </HStack>
            </Card>

            {(props.selectedWorkDetail.artifacts || []).length > 0 && (
              <VStack gap={3}>
                <Heading level={4}>归档产物</Heading>
                {props.selectedWorkDetail.artifacts.map((art: any) => (
                  <Card key={art.id} padding={4}>
                    <VStack gap={2}>
                      <HStack justify="between" align="center">
                        <Text weight="semibold">{art.title}</Text>
                        <Badge variant="neutral" label={`v${art.version}`} />
                      </HStack>
                      <Markdown>{art.content || ''}</Markdown>
                    </VStack>
                  </Card>
                ))}
              </VStack>
            )}

            {(props.selectedWorkDetail.messages || []).length > 0 && (
              <VStack gap={2}>
                <Heading level={4}>执行轨迹</Heading>
                {props.selectedWorkDetail.messages.map((m: any) => (
                  <Card key={m.id} padding={3} variant={m.role === 'user' ? 'muted' : 'default'}>
                    <VStack gap={1}>
                      <Text type="supporting" size="xsm" color="secondary">
                        {m.role} · {formatTime(m.createdAt)}
                      </Text>
                      <Markdown>{m.content || ''}</Markdown>
                    </VStack>
                  </Card>
                ))}
              </VStack>
            )}
          </VStack>
        ) : space ? (
          <VStack gap={5} maxWidth={900}>
            <HStack justify="between" align="start" wrap="wrap" gap={3}>
              <VStack gap={1}>
                <HStack gap={2} align="center" wrap="wrap">
                  <Badge variant={space.owner === 'agent' ? 'purple' : 'info'} label={space.owner === 'agent' ? '她的书房' : '工程空间'} />
                  {space.boundRepoPath && (() => {
                    const effectiveMode = space.accessMode === 'read_only' ? 'read_only' : space.sandboxMode || 'isolated_copy';
                    const meta = SANDBOX_MODE_BADGE[effectiveMode] || SANDBOX_MODE_BADGE.isolated_copy;
                    return <Badge variant={meta.variant} label={meta.label} />;
                  })()}
                </HStack>
                <Heading level={2}>{space.title}</Heading>
                {space.subtitle && <Text color="secondary">{space.subtitle}</Text>}
                {space.boundRepoPath && (
                  <HStack gap={1.5} align="center">
                    <FolderGit2 size={14} />
                    <Text type="code" size="xsm" color="secondary">
                      {space.boundRepoPath}
                    </Text>
                  </HStack>
                )}
              </VStack>
            </HStack>

            {props.selectedSpaceSandbox && (
              <Card padding={4}>
                <VStack gap={3}>
                  <HStack justify="between" align="center" wrap="wrap" gap={2}>
                    <HStack gap={2} align="center">
                      <Shield size={16} />
                      <Heading level={4}>沙箱工作区与出沙箱 Diff 海关</Heading>
                      <Badge
                        variant={props.selectedSpaceSandbox.diff?.hasChanges ? 'warning' : 'neutral'}
                        label={
                          props.selectedSpaceSandbox.diff?.hasChanges
                            ? `${props.selectedSpaceSandbox.diff.changedFiles?.length || 0} 个文件待交付`
                            : '沙箱无未提交变更'
                        }
                      />
                    </HStack>
                    <HStack gap={1.5} wrap="wrap">
                      <Button
                        label="刷新"
                        variant="ghost"
                        size="sm"
                        icon={<RefreshCw size={13} />}
                        clickAction={() => props.onRefreshSpaceSandbox(space.id)}
                      />
                      {props.selectedSpaceSandbox.diff?.canDeliver && props.selectedSpaceSandbox.diff?.hasChanges && (
                        <Button
                          label="生成待审 Diff"
                          variant="primary"
                          size="sm"
                          icon={<GitPullRequestArrow size={13} />}
                          clickAction={() => props.onProposeSpaceDiff(space.id, '从空间面板手动提交沙箱改动')}
                        />
                      )}
                      {props.selectedSpaceSandbox.info?.mode === 'isolated_copy' && (
                        <Button
                          label="重置隔离副本"
                          variant="secondary"
                          size="sm"
                          icon={<RotateCcw size={13} />}
                          clickAction={async () => {
                            if (!window.confirm('确认丢弃当前隔离副本中的未交付改动并从宿主机重新初始化沙箱吗？')) return;
                            await props.onResetSpaceSandbox(space.id);
                          }}
                        />
                      )}
                    </HStack>
                  </HStack>

                  <Grid columns={{ minWidth: 240 }} gap={2}>
                    <VStack gap={0.5}>
                      <Text type="supporting" size="xsm" color="secondary">
                        沙箱工作目录（策略：{props.selectedSpaceSandbox.info?.strategy || props.selectedSpaceSandbox.info?.mode || 'scratch'}）
                      </Text>
                      <Text type="code" size="xsm">
                        {props.selectedSpaceSandbox.info?.workDir}
                      </Text>
                    </VStack>
                    {space.boundRepoPath && space.owner === 'user' && (
                      <Selector
                        label="切换沙箱写入边界"
                        size="sm"
                        value={space.accessMode === 'read_only' ? 'read_only' : space.sandboxMode || 'isolated_copy'}
                        onChange={(v) => {
                          if (v) void props.onUpdateSpaceSandboxMode(space.id, v);
                        }}
                        options={SANDBOX_MODE_OPTS}
                      />
                    )}
                  </Grid>

                  {props.selectedSpaceSandbox.diff?.hasChanges && props.selectedSpaceSandbox.diff?.diffText && (
                    <Collapsible
                      defaultIsOpen
                      trigger={
                        <Text weight="semibold" size="sm">
                          当前沙箱未交付 Diff（{(props.selectedSpaceSandbox.diff.changedFiles || []).join(', ')}）
                        </Text>
                      }
                    >
                      <div style={{ paddingTop: 8 }}>
                        <CodeBlock
                          code={String(props.selectedSpaceSandbox.diff.diffText)}
                          language="diff"
                          isDiff
                          maxHeight={260}
                        />
                      </div>
                    </Collapsible>
                  )}

                  {(props.selectedSpaceSandbox.deliveries || []).length > 0 && (
                    <VStack gap={2}>
                      <Divider />
                      <Text type="label" size="xsm" color="secondary">
                        出沙箱交付记录
                      </Text>
                      {props.selectedSpaceSandbox.deliveries.slice(0, 6).map((deliv: any) => (
                        <Card key={deliv.id} padding={3} variant="muted">
                          <VStack gap={2}>
                            <HStack justify="between" align="center" wrap="wrap" gap={2}>
                              <HStack gap={1.5} align="center">
                                <Badge
                                  variant={
                                    deliv.status === 'applied'
                                      ? 'success'
                                      : deliv.status === 'pending'
                                        ? 'warning'
                                        : deliv.status === 'failed'
                                          ? 'error'
                                          : 'neutral'
                                  }
                                  label={deliv.status}
                                />
                                <Text weight="semibold" size="sm">
                                  {deliv.summary || `变更 ${(deliv.changedFiles || []).length} 个文件`}
                                </Text>
                              </HStack>
                              <Text type="supporting" size="xsm" color="secondary">
                                {formatTime(deliv.createdAt)}
                              </Text>
                            </HStack>
                            {(deliv.changedFiles || []).length > 0 && (
                              <Text type="code" size="xsm" color="secondary">
                                {deliv.changedFiles.join(' · ')}
                              </Text>
                            )}
                            {deliv.diffText && (
                              <CodeBlock code={String(deliv.diffText)} language="diff" isDiff maxHeight={200} isCollapsible />
                            )}
                            {deliv.status === 'pending' && (
                              <HStack gap={2} wrap="wrap">
                                <Button
                                  label="应用到宿主机仓库（自动备份）"
                                  variant="primary"
                                  size="sm"
                                  clickAction={() => props.onApplySandboxDelivery(deliv.id)}
                                />
                                <Button
                                  label="丢弃"
                                  variant="secondary"
                                  size="sm"
                                  clickAction={() => props.onDiscardSandboxDelivery(deliv.id, false)}
                                />
                                <Button
                                  label="丢弃并重置沙箱"
                                  variant="destructive"
                                  size="sm"
                                  clickAction={() => props.onDiscardSandboxDelivery(deliv.id, true)}
                                />
                              </HStack>
                            )}
                          </VStack>
                        </Card>
                      ))}
                    </VStack>
                  )}
                </VStack>
              </Card>
            )}

            <Grid columns={{ minWidth: 320 }} gap={4}>
              <Card padding={4}>
                <VStack gap={3}>
                  <Heading level={4}>空间简报与研究笔记</Heading>
                  <TextArea
                    label="简报正文"
                    isLabelHidden
                    rows={7}
                    value={briefDraft}
                    onChange={setBriefDraft}
                    placeholder="记录这个空间或课题的背景、结论与线索（Markdown）…"
                  />
                  <Button
                    label="保存简报"
                    variant="primary"
                    size="sm"
                    clickAction={() => props.onSaveBrief(space.id, briefDraft)}
                  />
                </VStack>
              </Card>

              <Card padding={4}>
                <VStack gap={3}>
                  <Heading level={4}>结构化清单</Heading>
                  <HStack gap={2}>
                    <div style={{ flex: 1 }}>
                      <TextInput
                        label="新增条目"
                        isLabelHidden
                        size="sm"
                        value={newCheckItem}
                        onChange={setNewCheckItem}
                        placeholder="添加一项待办或验证点…"
                      />
                    </div>
                    <Button
                      label="添加"
                      variant="secondary"
                      size="sm"
                      isDisabled={!newCheckItem.trim()}
                      clickAction={async () => {
                        const normalized = checklist.map((c, idx) => ({
                          id: c.id || `chk_${idx}`,
                          label: c.label ?? c.text ?? '',
                          done: Boolean(c.done),
                        }));
                        const next = [...normalized, { id: `chk_${Date.now()}`, label: newCheckItem.trim(), done: false }];
                        await props.onUpdateChecklist(space.id, next);
                        setNewCheckItem('');
                      }}
                    />
                  </HStack>
                  {checklist.length === 0 ? (
                    <Text type="supporting" size="xsm" color="secondary">
                      暂无清单项
                    </Text>
                  ) : (
                    <VStack gap={1.5}>
                      {checklist.map((item, idx) => (
                        <CheckboxInput
                          key={item.id || idx}
                          label={item.label ?? item.text ?? ''}
                          size="sm"
                          value={Boolean(item.done)}
                          onChange={(checked) => {
                            const next = checklist.map((c, i) => ({
                              id: c.id || `chk_${i}`,
                              label: c.label ?? c.text ?? '',
                              done: i === idx ? checked : Boolean(c.done),
                            }));
                            void props.onUpdateChecklist(space.id, next);
                          }}
                        />
                      ))}
                    </VStack>
                  )}
                </VStack>
              </Card>
            </Grid>

            <Card padding={4}>
              <VStack gap={3}>
                <Heading level={4}>在此空间发起后台 Work / Coding 任务</Heading>
                <Grid columns={{ minWidth: 220 }} gap={2}>
                  <TextInput
                    label="任务标题"
                    size="sm"
                    value={workTitle}
                    onChange={setWorkTitle}
                    placeholder="如：排查检索召回退化"
                  />
                  <Selector
                    label="执行配置"
                    size="sm"
                    value={workProfile}
                    onChange={(v) => setWorkProfile(v || 'coding')}
                    options={[
                      { value: 'coding', label: 'Coding Profile（代码读写与沙箱单测）' },
                      { value: 'general', label: 'General Profile（深度研究与文档整理）' },
                    ]}
                  />
                </Grid>
                <TextArea
                  label="任务目标"
                  rows={2}
                  value={workGoal}
                  onChange={setWorkGoal}
                  placeholder="明确说明要交付什么结果或运行什么验证…"
                />
                <HStack justify="end">
                  <Button
                    label="派发任务"
                    variant="primary"
                    size="sm"
                    isDisabled={!workTitle.trim() || !workGoal.trim()}
                    clickAction={async () => {
                      await props.onSpawnWork({
                        title: workTitle.trim(),
                        goal: workGoal.trim(),
                        profile: workProfile,
                        spaceId: space.id,
                      });
                      setWorkTitle('');
                      setWorkGoal('');
                    }}
                  />
                </HStack>
              </VStack>
            </Card>

            {(props.selectedSpaceDetail?.workSessions || []).length > 0 && (
              <VStack gap={2}>
                <Heading level={4}>关联任务会话</Heading>
                <Grid columns={{ minWidth: 260 }} gap={3}>
                  {props.selectedSpaceDetail.workSessions.map((wk: any) => (
                    <ClickableCard key={wk.id} label={wk.title} padding={3} onClick={() => props.onSelectWork(wk.id)}>
                      <HStack justify="between" align="center">
                        <Text weight="semibold" size="sm">
                          {wk.title}
                        </Text>
                        <Badge variant={wk.status === 'completed' ? 'success' : 'info'} label={wk.status} />
                      </HStack>
                    </ClickableCard>
                  ))}
                </Grid>
              </VStack>
            )}

            {(props.selectedSpaceDetail?.artifacts || []).length > 0 && (
              <VStack gap={2}>
                <Heading level={4}>空间产物</Heading>
                {props.selectedSpaceDetail.artifacts.map((art: any) => (
                  <Card key={art.id} padding={3}>
                    <VStack gap={2}>
                      <HStack justify="between" align="center">
                        <Text weight="semibold" size="sm">
                          {art.title}
                        </Text>
                        <Badge variant="neutral" label={`v${art.version}`} />
                      </HStack>
                      <CodeBlock code={String(art.content || '').slice(0, 2000)} language="markdown" isCollapsible />
                    </VStack>
                  </Card>
                ))}
              </VStack>
            )}
          </VStack>
        ) : (
          <EmptyState
            icon={<BookOpen size={28} />}
            title="选择一个空间或她的书房课题"
            description="在左侧选择已有空间，或新建一个项目空间 / 研究课题开始沉淀。"
          />
        )}
      </div>
    </div>
  );
}
