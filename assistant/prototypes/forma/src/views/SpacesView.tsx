import React, { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { HStack } from '@astryxdesign/core/HStack';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { Check, FolderGit2, PanelLeft, Pause, Play, Plus } from 'lucide-react';
import type { MockSpace, MockWorkItem } from '../data';

export interface SpacesViewProps {
  navCollapsed: boolean;
  onExpandNav: () => void;
  spaces: MockSpace[];
  works: MockWorkItem[];
  onCreateSpace: (owner: 'user' | 'agent', title: string, subtitle: string) => void;
  onSaveBrief: (spaceId: string, brief: string) => void;
  onToggleCheck: (spaceId: string, itemId: string) => void;
  onAddCheck: (spaceId: string, text: string) => void;
  onToggleWorkStatus: (workId: string) => void;
}

export function SpacesView(props: SpacesViewProps) {
  const [ownerTab, setOwnerTab] = useState<'user' | 'agent'>('user');
  const [selectedSpaceId, setSelectedSpaceId] = useState<string>(props.spaces[0]?.id || '');
  const [selectedWorkId, setSelectedWorkId] = useState<string | null>(null);

  const [editingBrief, setEditingBrief] = useState(false);
  const [briefDraft, setBriefDraft] = useState('');
  const [newCheck, setNewCheck] = useState('');

  // Astryx Dialog for creating a space (no window.prompt!)
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSub, setNewSub] = useState('');

  const filteredSpaces = props.spaces.filter((s) => s.owner === ownerTab);
  const activeSpace =
    filteredSpaces.find((s) => s.id === selectedSpaceId) || filteredSpaces[0] || null;
  const activeWork = selectedWorkId
    ? props.works.find((w) => w.id === selectedWorkId) || null
    : null;

  useEffect(() => {
    setBriefDraft(activeSpace?.brief || '');
    setEditingBrief(false);
  }, [activeSpace?.id]);

  return (
    <div className="fa-stage-shell" data-nav-collapsed={props.navCollapsed ? 'true' : 'false'}>
      <section className="fa-plane">
        {props.navCollapsed && (
          <header className="fa-top-bar" style={{ borderBottom: '1px solid var(--color-border)' }}>
            <button
              type="button"
              className="fa-icon-btn"
              title="展开侧栏"
              aria-label="展开侧栏"
              onClick={props.onExpandNav}
            >
              <PanelLeft size={15} strokeWidth={1.45} />
            </button>
          </header>
        )}
        <div className="fa-split">
      <aside className="fa-split-rail">
        <div className="fa-underline-tabs">
          <button
            type="button"
            className="fa-underline-tab"
            data-active={ownerTab === 'user' ? 'true' : 'false'}
            onClick={() => {
              setOwnerTab('user');
              setSelectedWorkId(null);
            }}
          >
            我的空间
          </button>
          <button
            type="button"
            className="fa-underline-tab"
            data-active={ownerTab === 'agent' ? 'true' : 'false'}
            onClick={() => {
              setOwnerTab('agent');
              setSelectedWorkId(null);
            }}
          >
            自主课题
          </button>
        </div>

        <div className="fa-section-kicker" style={{ paddingTop: 4 }}>
          <span>{ownerTab === 'user' ? '长期项目' : '持续研究'}</span>
          <Button
            label="新建"
            variant="ghost"
            size="sm"
            isIconOnly
            icon={<Plus size={13} />}
            onClick={() => setCreateOpen(true)}
          />
        </div>

        <VStack gap={0.5}>
          {filteredSpaces.map((sp) => (
            <button
              key={sp.id}
              type="button"
              className="fa-list-row"
              data-active={!selectedWorkId && activeSpace?.id === sp.id ? 'true' : 'false'}
              onClick={() => {
                setSelectedWorkId(null);
                setSelectedSpaceId(sp.id);
              }}
            >
              <div className="fa-list-row-title">
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {sp.title}
                </span>
                {sp.repoPath && (
                  <span className="fa-nav-subtle">
                    {sp.accessMode === 'read_only' ? '只读' : '读写'}
                  </span>
                )}
              </div>
              {sp.subtitle && <div className="fa-list-row-sub">{sp.subtitle}</div>}
            </button>
          ))}
        </VStack>

        <div className="fa-section-kicker">
          <span>后台任务</span>
          <span className="fa-num">{props.works.length}</span>
        </div>

        <VStack gap={0.5}>
          {props.works.map((wk) => (
            <button
              key={wk.id}
              type="button"
              className="fa-list-row"
              data-active={selectedWorkId === wk.id ? 'true' : 'false'}
              onClick={() => setSelectedWorkId(wk.id)}
            >
              <div className="fa-list-row-title">
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {wk.title}
                </span>
                {wk.status === 'running' && <span className="fa-nav-dot" />}
              </div>
              <div className="fa-list-row-sub">
                {wk.status === 'running' ? '进行中' : wk.status === 'paused' ? '已暂停' : '已完成'} ·{' '}
                {wk.updatedAt}
              </div>
            </button>
          ))}
        </VStack>
      </aside>

      <div className="fa-split-detail">
        {activeWork ? (
          <div style={{ maxWidth: 680 }}>
            <HStack justify="between" align="start" gap={4} wrap="wrap">
              <div>
                <div style={{ fontSize: 12, color: 'var(--fa-accent-strong)', marginBottom: 6 }}>
                  后台任务 · {activeWork.profile === 'coding' ? '代码沙箱' : '研究整理'}
                </div>
                <h1 className="fa-page-title">{activeWork.title}</h1>
                <p className="fa-page-sub fa-num">
                  {activeWork.model} · 更新于 {activeWork.updatedAt}
                </p>
              </div>
              <Button
                label={activeWork.status === 'running' ? '暂停任务' : '恢复运行'}
                variant="secondary"
                size="sm"
                icon={activeWork.status === 'running' ? <Pause size={13} /> : <Play size={13} />}
                onClick={() => props.onToggleWorkStatus(activeWork.id)}
              />
            </HStack>

            <div className="fa-doc-slab" style={{ marginTop: 24 }}>
              <h3>执行轨迹</h3>
              <VStack gap={3}>
                {activeWork.trace.map((step) => (
                  <div
                    key={step.id}
                    style={{
                      paddingLeft: 14,
                      borderLeft: '1.5px solid var(--color-border-emphasized)',
                    }}
                  >
                    <div
                      className="fa-num"
                      style={{ fontSize: 11.5, color: 'var(--color-text-disabled)', marginBottom: 4 }}
                    >
                      {step.role} · {step.time}
                    </div>
                    <div style={{ fontSize: 14, lineHeight: 1.72, color: 'var(--color-text-primary)' }}>
                      {step.content}
                    </div>
                  </div>
                ))}
              </VStack>
            </div>
          </div>
        ) : activeSpace ? (
          <div style={{ maxWidth: 680 }}>
            <div style={{ marginBottom: 24 }}>
              <div style={{ fontSize: 12, color: 'var(--fa-accent-strong)', marginBottom: 6 }}>
                {activeSpace.owner === 'agent' ? '自主课题' : '长期空间'}
              </div>
              <h1 className="fa-page-title">{activeSpace.title}</h1>
              {activeSpace.subtitle && <p className="fa-page-sub">{activeSpace.subtitle}</p>}
              {activeSpace.repoPath && (
                <HStack gap={1.5} align="center" style={{ marginTop: 10 }}>
                  <FolderGit2 size={13} style={{ color: 'var(--color-icon-secondary)' }} />
                  <Text type="code" size="xsm" color="secondary">
                    {activeSpace.repoPath}
                  </Text>
                </HStack>
              )}
            </div>

            <div className="fa-doc-slab">
              <HStack justify="between" align="center" style={{ marginBottom: 10 }}>
                <h3 style={{ margin: 0 }}>简报与笔记</h3>
                {!editingBrief && (
                  <button
                    type="button"
                    className="fa-micro-btn"
                    onClick={() => setEditingBrief(true)}
                  >
                    编辑
                  </button>
                )}
              </HStack>

              {editingBrief ? (
                <VStack gap={2}>
                  <TextArea
                    label="简报"
                    isLabelHidden
                    rows={6}
                    value={briefDraft}
                    onChange={setBriefDraft}
                  />
                  <HStack gap={2} justify="end">
                    <Button
                      label="取消"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setBriefDraft(activeSpace.brief);
                        setEditingBrief(false);
                      }}
                    />
                    <Button
                      label="保存"
                      variant="primary"
                      size="sm"
                      className="fa-keycap-primary"
                      onClick={() => {
                        props.onSaveBrief(activeSpace.id, briefDraft);
                        setEditingBrief(false);
                      }}
                    />
                  </HStack>
                </VStack>
              ) : (
                <div
                  style={{
                    whiteSpace: 'pre-wrap',
                    fontSize: 14.5,
                    lineHeight: 1.8,
                    color: 'var(--color-text-secondary)',
                  }}
                >
                  {activeSpace.brief}
                </div>
              )}
            </div>

            <div className="fa-doc-slab">
              <h3>清单</h3>
              <div>
                {activeSpace.checklist.map((item) => (
                  <div
                    key={item.id}
                    className="fa-check-row"
                    data-done={item.done ? 'true' : 'false'}
                    role="checkbox"
                    aria-checked={item.done}
                    tabIndex={0}
                    onClick={() => props.onToggleCheck(activeSpace.id, item.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        props.onToggleCheck(activeSpace.id, item.id);
                      }
                    }}
                  >
                    <span className="fa-check-box">
                      {item.done && <Check size={11} strokeWidth={2.5} />}
                    </span>
                    <span>{item.text}</span>
                  </div>
                ))}
              </div>
              <HStack gap={2} style={{ marginTop: 12 }}>
                <div style={{ flex: 1 }}>
                  <TextInput
                    label="新增待办"
                    isLabelHidden
                    size="sm"
                    value={newCheck}
                    onChange={setNewCheck}
                    placeholder="添加一项待办或验证点，回车确认…"
                    onKeyDown={(e: any) => {
                      if (e.key === 'Enter' && newCheck.trim()) {
                        props.onAddCheck(activeSpace.id, newCheck.trim());
                        setNewCheck('');
                      }
                    }}
                  />
                </div>
                <Button
                  label="添加"
                  variant="secondary"
                  size="sm"
                  className="fa-keycap-secondary"
                  isDisabled={!newCheck.trim()}
                  onClick={() => {
                    if (!newCheck.trim()) return;
                    props.onAddCheck(activeSpace.id, newCheck.trim());
                    setNewCheck('');
                  }}
                />
              </HStack>
            </div>

            {activeSpace.artifacts.length > 0 && (
              <div className="fa-doc-slab">
                <h3>归档产物</h3>
                <VStack gap={3}>
                  {activeSpace.artifacts.map((art) => (
                    <div key={art.id}>
                      <HStack justify="between" align="center" style={{ marginBottom: 8 }}>
                        <Text size="sm" weight="medium">
                          {art.title}
                        </Text>
                        <span className="fa-nav-subtle fa-num">v{art.version}</span>
                      </HStack>
                      <div className="fa-recessed-well">
                        <CodeBlock code={art.content} language="text" />
                      </div>
                    </div>
                  ))}
                </VStack>
              </div>
            )}
          </div>
        ) : null}
      </div>

        </div>
      </section>
      <Dialog isOpen={createOpen} onOpenChange={setCreateOpen} width={440}>
        <Layout
          header={
            <DialogHeader
              title={ownerTab === 'agent' ? '新建自主课题' : '新建空间'}
              onOpenChange={setCreateOpen}
            />
          }
          content={
            <LayoutContent>
              <VStack gap={3}>
                <TextInput
                  label="名称"
                  value={newTitle}
                  onChange={setNewTitle}
                  placeholder="输入空间或课题名称"
                />
                <TextInput
                  label="一句说明（可选）"
                  value={newSub}
                  onChange={setNewSub}
                  placeholder="这个空间关注什么方向"
                />
              </VStack>
            </LayoutContent>
          }
          footer={
            <LayoutFooter>
              <HStack gap={2} justify="end" width="100%">
                <Button label="取消" variant="ghost" size="sm" onClick={() => setCreateOpen(false)} />
                <Button
                  label="创建"
                  variant="primary"
                  size="sm"
                  isDisabled={!newTitle.trim()}
                  onClick={() => {
                    props.onCreateSpace(ownerTab, newTitle.trim(), newSub.trim());
                    setNewTitle('');
                    setNewSub('');
                    setCreateOpen(false);
                  }}
                />
              </HStack>
            </LayoutFooter>
          }
        />
      </Dialog>
    </div>
  );
}
