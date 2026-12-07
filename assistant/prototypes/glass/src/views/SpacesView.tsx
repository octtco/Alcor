import React, { useEffect, useState } from 'react';
import { Button, Checkbox, Input, Modal, ScrollArea, SegmentedControl } from 'glisse';
import { ChevronDown, ChevronRight, FileText, Plus } from 'lucide-react';
import type { Locale, SpaceRecord } from '../data';

export interface SpacesViewProps {
  locale: Locale;
  spaces: SpaceRecord[];
  initialSpaceId?: string | null;
  onToggleChecklist: (spaceId: string, itemId: string) => void;
  onAddChecklist: (spaceId: string, text: string) => void;
  onUpdateBrief: (spaceId: string, brief: string) => void;
  onCreateSpace: (payload: { title: string; subtitle: string; brief: string }) => void;
}

export function SpacesView(props: SpacesViewProps) {
  const { locale } = props;
  const [owner, setOwner] = useState<'user' | 'agent'>('user');
  const filtered = props.spaces.filter((s) => s.owner === owner);
  const [activeId, setActiveId] = useState<string>(props.initialSpaceId || filtered[0]?.id || '');

  const [editingBrief, setEditingBrief] = useState(false);
  const [briefDraft, setBriefDraft] = useState('');
  const [taskDraft, setTaskDraft] = useState('');
  const [openDocs, setOpenDocs] = useState<Record<string, boolean>>({});

  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSub, setNewSub] = useState('');
  const [newBrief, setNewBrief] = useState('');

  useEffect(() => {
    if (props.initialSpaceId) {
      const target = props.spaces.find((s) => s.id === props.initialSpaceId);
      if (target) {
        setOwner(target.owner);
        setActiveId(target.id);
      }
    }
  }, [props.initialSpaceId]);

  useEffect(() => {
    if (!filtered.some((s) => s.id === activeId)) {
      setActiveId(filtered[0]?.id || '');
    }
    setEditingBrief(false);
  }, [owner, props.spaces.length]);

  const active = filtered.find((s) => s.id === activeId) || filtered[0] || null;

  const submitTask = () => {
    if (!active || !taskDraft.trim()) return;
    props.onAddChecklist(active.id, taskDraft.trim());
    setTaskDraft('');
  };

  const submitCreate = () => {
    if (!newTitle.trim()) return;
    props.onCreateSpace({
      title: newTitle.trim(),
      subtitle: newSub.trim() || (locale === 'en' ? 'Shared project context' : '长期跟进的协作上下文'),
      brief:
        newBrief.trim() ||
        (locale === 'en'
          ? 'Keep decisions, open questions, and distilled side-chat notes here.'
          : '在这里沉淀目标、未决问题与从旁聊带回的结论。'),
    });
    setNewTitle('');
    setNewSub('');
    setNewBrief('');
    setCreateOpen(false);
    setOwner('user');
  };

  return (
    <>
      <ScrollArea bar={64} className="g-scroll-root">
        <div className="g-page-column wide">
          <div className="g-section-head">
            <div>
              <h1 className="g-h1">{locale === 'en' ? 'Spaces' : '空间'}</h1>
              <p className="g-subtitle">
                {locale === 'en'
                  ? 'Shared project briefs, checklists, and distilled notes.'
                  : '长期事项的简报、推进清单与旁聊沉淀文档。'}
              </p>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <SegmentedControl
                aria-label={locale === 'en' ? 'Space owner' : '空间归属'}
                size="sm"
                items={[
                  { value: 'user', label: locale === 'en' ? 'My Spaces' : '我的空间' },
                  { value: 'agent', label: locale === 'en' ? 'Agent Spaces' : '助手空间' },
                ]}
                value={owner}
                onValueChange={(v) => setOwner(v as 'user' | 'agent')}
              />
              <Button
                size="sm"
                variant="filled"
                icon={<Plus />}
                onClick={() => setCreateOpen(true)}
              >
                {locale === 'en' ? 'New Space' : '新建空间'}
              </Button>
            </div>
          </div>

          <div className="g-space-tabs" role="tablist">
            {filtered.map((s) => {
              const done = s.checklist.filter((c) => c.done).length;
              return (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={active?.id === s.id}
                  className="g-space-tab"
                  data-active={active?.id === s.id ? 'true' : 'false'}
                  onClick={() => {
                    setActiveId(s.id);
                    setEditingBrief(false);
                  }}
                >
                  <span>{s.title}</span>
                  <span className="g-tag-muted g-num">
                    {done}/{s.checklist.length}
                  </span>
                </button>
              );
            })}
          </div>

          {active && (
            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'baseline',
                  justifyContent: 'space-between',
                  gap: 16,
                  flexWrap: 'wrap',
                  marginBottom: 14,
                }}
              >
                <div>
                  <h2 className="g-h2" style={{ fontSize: 18 }}>
                    {active.title}
                  </h2>
                  <p className="g-body-copy" style={{ fontSize: 13 }}>
                    {active.subtitle}
                  </p>
                </div>

                {active.repoLabel && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      fontSize: 12,
                      color: 'var(--g-ink-3)',
                    }}
                  >
                    <span style={{ fontFamily: 'var(--g-font-mono)' }}>{active.repoLabel}</span>
                    <span>{active.accessLabel}</span>
                  </div>
                )}
              </div>

              {editingBrief ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <textarea
                    className="g-textarea-clean"
                    rows={4}
                    value={briefDraft}
                    onChange={(e) => setBriefDraft(e.target.value)}
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <Button size="sm" variant="glass" onClick={() => setEditingBrief(false)}>
                      {locale === 'en' ? 'Cancel' : '取消'}
                    </Button>
                    <Button
                      size="sm"
                      variant="filled"
                      onClick={() => {
                        props.onUpdateBrief(active.id, briefDraft.trim() || active.brief);
                        setEditingBrief(false);
                      }}
                    >
                      {locale === 'en' ? 'Save brief' : '保存简报'}
                    </Button>
                  </div>
                </div>
              ) : (
                <div
                  className="g-brief-box"
                  role="button"
                  tabIndex={0}
                  title={locale === 'en' ? 'Click to edit brief' : '点击编辑简报'}
                  onClick={() => {
                    setBriefDraft(active.brief);
                    setEditingBrief(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setBriefDraft(active.brief);
                      setEditingBrief(true);
                    }
                  }}
                >
                  {active.brief}
                </div>
              )}

              <section className="g-space-block">
                <div className="g-pulse-meta-row" style={{ marginBottom: 8 }}>
                  <span className="g-day-heading" style={{ margin: 0 }}>
                    {locale === 'en' ? 'Checklist' : '推进清单'}
                  </span>
                  <span className="g-tag-muted g-num">
                    {active.checklist.filter((c) => c.done).length} / {active.checklist.length}
                  </span>
                </div>

                <div>
                  {active.checklist.map((item) => (
                    <label
                      key={item.id}
                      className="g-check-item"
                      data-done={item.done ? 'true' : 'false'}
                    >
                      <Checkbox
                        checked={item.done}
                        onCheckedChange={() => props.onToggleChecklist(active.id, item.id)}
                      />
                      <span>{item.text}</span>
                    </label>
                  ))}
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    marginTop: 12,
                    maxWidth: 460,
                  }}
                >
                  <div style={{ flex: 1 }}>
                    <Input
                      aria-label={locale === 'en' ? 'Add checklist item' : '添加清单项'}
                      size="sm"
                      value={taskDraft}
                      onValueChange={setTaskDraft}
                      placeholder={locale === 'en' ? 'Add a next step...' : '添加一条下一步事项...'}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          submitTask();
                        }
                      }}
                    />
                  </div>
                  <Button size="sm" variant="glass" onClick={submitTask}>
                    {locale === 'en' ? 'Add' : '添加'}
                  </Button>
                </div>
              </section>

              <section className="g-space-block">
                <h3 className="g-day-heading">
                  {locale === 'en' ? 'Linked Documents' : '关联沉淀文档'}
                </h3>

                {active.docs.length === 0 ? (
                  <p className="g-body-copy" style={{ fontSize: 13 }}>
                    {locale === 'en'
                      ? 'No documents distilled into this space yet.'
                      : '暂无从旁聊沉淀进来的文档。'}
                  </p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {active.docs.map((doc) => {
                      const open = Boolean(openDocs[doc.id]);
                      return (
                        <div key={doc.id}>
                          <button
                            type="button"
                            className="g-doc-row"
                            onClick={() =>
                              setOpenDocs((prev) => ({ ...prev, [doc.id]: !prev[doc.id] }))
                            }
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
                              <span className="g-artifact-ico">
                                <FileText size={14} strokeWidth={1.65} />
                              </span>
                              <div className="g-artifact-text">
                                <span className="g-artifact-title">
                                  {doc.title}{' '}
                                  <span className="g-tag-muted g-num" style={{ marginLeft: 6 }}>
                                    {doc.version}
                                  </span>
                                </span>
                                <span className="g-artifact-meta">{doc.summary}</span>
                              </div>
                            </div>
                            {open ? (
                              <ChevronDown size={14} strokeWidth={1.6} />
                            ) : (
                              <ChevronRight size={14} strokeWidth={1.6} />
                            )}
                          </button>

                          {open && (
                            <div
                              style={{
                                margin: '4px 0 12px 46px',
                                padding: '12px 14px',
                                borderRadius: 10,
                                border: '1px solid var(--g-hairline)',
                                background: 'var(--g-surface-solid)',
                                fontFamily: 'var(--g-font-mono)',
                                fontSize: 12,
                                lineHeight: 1.65,
                                whiteSpace: 'pre-wrap',
                                color: 'var(--g-ink-2)',
                              }}
                            >
                              {doc.content}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      </ScrollArea>

      <Modal
        open={createOpen}
        onOpenChange={setCreateOpen}
        size="sm"
        title={locale === 'en' ? 'New Space' : '新建空间'}
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button variant="glass" onClick={() => setCreateOpen(false)}>
              {locale === 'en' ? 'Cancel' : '取消'}
            </Button>
            <Button variant="filled" onClick={submitCreate}>
              {locale === 'en' ? 'Create' : '创建'}
            </Button>
          </div>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Input
            aria-label={locale === 'en' ? 'Space title' : '空间名称'}
            value={newTitle}
            onValueChange={setNewTitle}
            placeholder={locale === 'en' ? 'Name this space...' : '空间名称，例如：语音采集与离线同步'}
          />
          <Input
            aria-label={locale === 'en' ? 'Subtitle' : '一句话说明'}
            value={newSub}
            onValueChange={setNewSub}
            placeholder={locale === 'en' ? 'Short focus description...' : '简短说明这个空间的关注范围...'}
          />
          <textarea
            className="g-textarea-clean"
            rows={3}
            value={newBrief}
            onChange={(e) => setNewBrief(e.target.value)}
            placeholder={locale === 'en' ? 'Shared brief...' : '写下背景或当前目标...'}
          />
        </div>
      </Modal>
    </>
  );
}
