import React, { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { HStack } from '@astryxdesign/core/HStack';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { Check, ChevronDown, ChevronRight, PanelLeft } from 'lucide-react';
import { CosmosTabs } from '../components/CosmosTabs';
import { DiaStackGraphic } from '../components/DiaDocStack';
import type { MockSpace } from '../data';
import { UI_STRINGS, type Locale } from '../i18n';

type SpaceOwnerTab = 'user' | 'agent';

export interface SpacesViewProps {
  chrome?: 'board' | 'canvas' | 'sheet';
  locale: Locale;
  navCollapsed: boolean;
  onExpandNav: () => void;
  spaces: MockSpace[];
  onToggleChecklist: (spaceId: string, itemId: string) => void;
  onAddChecklist: (spaceId: string, text: string) => void;
  onUpdateBrief: (spaceId: string, brief: string) => void;
  onCreateSpace: (payload: { title: string; subtitle: string; brief: string }) => void;
}

export function SpacesView(props: SpacesViewProps) {
  const t = UI_STRINGS[props.locale];
  const [ownerTab, setOwnerTab] = useState<SpaceOwnerTab>('user');
  const filtered = props.spaces.filter((s) => s.owner === ownerTab);
  const [activeId, setActiveId] = useState<string>(filtered[0]?.id || '');

  const [editingBrief, setEditingBrief] = useState(false);
  const [briefDraft, setBriefDraft] = useState('');
  const [newTask, setNewTask] = useState('');
  const [openArtifactIds, setOpenArtifactIds] = useState<Record<string, boolean>>({});

  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSubtitle, setNewSubtitle] = useState('');
  const [newBrief, setNewBrief] = useState('');

  const ownerOptions: Array<{ value: SpaceOwnerTab; label: string }> = [
    { value: 'user', label: t.spaces.tabs.user },
    { value: 'agent', label: t.spaces.tabs.agent },
  ];

  useEffect(() => {
    if (!filtered.some((s) => s.id === activeId)) {
      setActiveId(filtered[0]?.id || '');
    }
    setEditingBrief(false);
  }, [ownerTab, props.spaces.length]);

  const activeSpace = filtered.find((s) => s.id === activeId) || filtered[0] || null;

  const startBriefEdit = () => {
    if (!activeSpace) return;
    setBriefDraft(activeSpace.brief);
    setEditingBrief(true);
  };

  const saveBrief = () => {
    if (!activeSpace) return;
    props.onUpdateBrief(activeSpace.id, briefDraft.trim() || activeSpace.brief);
    setEditingBrief(false);
  };

  const handleAddTask = () => {
    if (!activeSpace || !newTask.trim()) return;
    props.onAddChecklist(activeSpace.id, newTask.trim());
    setNewTask('');
  };

  const handleCreateSpace = () => {
    if (!newTitle.trim()) return;
    props.onCreateSpace({
      title: newTitle.trim(),
      subtitle: newSubtitle.trim() || t.spaces.defaultSub,
      brief: newBrief.trim() || t.spaces.defaultBrief,
    });
    setNewTitle('');
    setNewSubtitle('');
    setNewBrief('');
    setCreateOpen(false);
    setOwnerTab('user');
  };

  const toggleArtifact = (id: string) => {
    setOpenArtifactIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const chrome = props.chrome || 'board';
  const isEmbedded = chrome === 'canvas' || chrome === 'sheet';

  return (
    <section
      className={
        chrome === 'board' ? 's-board' : chrome === 'sheet' ? 's-sheet-body' : 's-canvas-pane'
      }
    >
      {!isEmbedded && (
        <header className="s-board-head">
          <div className="s-top-left">
            {props.navCollapsed && (
              <button
                type="button"
                className="s-icon-btn"
                title={t.rail.expand}
                aria-label={t.rail.expand}
                onClick={props.onExpandNav}
              >
                <PanelLeft size={15} strokeWidth={1.55} />
              </button>
            )}
            <span className="s-top-title">{t.spaces.title}</span>
            <span className="s-top-meta">· {t.spaces.subtitle}</span>
          </div>

          <HStack gap={2} align="center" style={{ flexShrink: 0 }}>
            <CosmosTabs options={ownerOptions} value={ownerTab} onChange={setOwnerTab} />
            <Button
              label={t.spaces.newSpace}
              size="sm"
              variant="primary"
              onClick={() => setCreateOpen(true)}
            />
          </HStack>
        </header>
      )}

      <div className="s-page-scroll">
        <div className="s-page wide" style={isEmbedded ? { paddingTop: 14 } : undefined}>
          {isEmbedded && (
            <div className="s-editorial-head">
              <div>
                <h1 className="s-editorial-title">{t.spaces.title}</h1>
                <p className="s-editorial-sub">{t.spaces.subtitle}</p>
              </div>
              <HStack gap={2} align="center" style={{ flexShrink: 0 }}>
                <CosmosTabs options={ownerOptions} value={ownerTab} onChange={setOwnerTab} />
                <Button
                  label={t.spaces.newSpace}
                  size="sm"
                  variant="primary"
                  onClick={() => setCreateOpen(true)}
                />
              </HStack>
            </div>
          )}
          {/* Clean underline space switcher — clearly distinct from Cosmos tabs */}
          <div className="s-space-strip">
            {filtered.map((s) => {
              const doneCount = s.checklist.filter((c) => c.done).length;
              return (
                <button
                  key={s.id}
                  type="button"
                  className="s-space-tab"
                  data-active={activeSpace?.id === s.id ? 'true' : 'false'}
                  onClick={() => {
                    setActiveId(s.id);
                    setEditingBrief(false);
                  }}
                >
                  <span>{s.title}</span>
                  <span
                    className="s-num"
                    style={{ fontSize: 11.5, color: 'var(--color-text-disabled)' }}
                  >
                    {doneCount}/{s.checklist.length}
                  </span>
                </button>
              );
            })}
          </div>

          {activeSpace && (
            <div key={activeSpace.id}>
              {/* Open Pure-White Brief */}
              <section>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    justifyContent: 'space-between',
                    gap: 12,
                    marginBottom: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <h2
                      style={{
                        margin: 0,
                        fontFamily: 'var(--font-family-heading)',
                        fontSize: 17.5,
                        fontWeight: 600,
                        letterSpacing: '-0.022em',
                        color: 'var(--color-text-primary)',
                      }}
                    >
                      {activeSpace.title}
                    </h2>
                    <p
                      style={{
                        margin: '2px 0 0',
                        fontSize: 12.5,
                        color: 'var(--color-text-secondary)',
                      }}
                    >
                      {activeSpace.subtitle}
                    </p>
                  </div>

                  {activeSpace.repoPath && (
                    <span
                      className="s-kicker"
                      style={{ fontFamily: 'var(--font-family-code)', fontSize: 11.5 }}
                      title={activeSpace.repoPath}
                    >
                      <span>{activeSpace.repoPath.split('/').slice(-2).join('/')}</span>
                      <span style={{ opacity: 0.65 }}>
                        ·{' '}
                        {activeSpace.accessMode === 'read_write'
                          ? t.spaces.readWrite
                          : t.spaces.readOnly}
                      </span>
                    </span>
                  )}
                </div>

                {editingBrief ? (
                  <VStack gap={2}>
                    <TextArea
                      label={t.spaces.briefLabel}
                      isLabelHidden
                      value={briefDraft}
                      onChange={setBriefDraft}
                      rows={4}
                    />
                    <HStack gap={1.5} justify="end">
                      <Button
                        label={t.spaces.cancel}
                        size="sm"
                        variant="ghost"
                        onClick={() => setEditingBrief(false)}
                      />
                      <Button
                        label={t.spaces.saveBrief}
                        size="sm"
                        variant="primary"
                        onClick={saveBrief}
                      />
                    </HStack>
                  </VStack>
                ) : (
                  <div
                    className="s-brief-text"
                    role="button"
                    tabIndex={0}
                    title={t.spaces.clickEditBrief}
                    onClick={startBriefEdit}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        startBriefEdit();
                      }
                    }}
                  >
                    {activeSpace.brief}
                  </div>
                )}
              </section>

              {/* Cardless Checklist directly on pure white canvas */}
              <section className="s-space-section">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 6,
                  }}
                >
                  <span className="s-kicker">{t.spaces.checklistTitle}</span>
                  <span className="s-num" style={{ fontSize: 12, color: 'var(--color-text-disabled)' }}>
                    {t.spaces.completedOf(
                      activeSpace.checklist.filter((c) => c.done).length,
                      activeSpace.checklist.length
                    )}
                  </span>
                </div>

                <div>
                  {activeSpace.checklist.map((item) => (
                    <div
                      key={item.id}
                      className="s-check-row"
                      role="checkbox"
                      aria-checked={item.done}
                      tabIndex={0}
                      data-done={item.done ? 'true' : 'false'}
                      onClick={() => props.onToggleChecklist(activeSpace.id, item.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          props.onToggleChecklist(activeSpace.id, item.id);
                        }
                      }}
                    >
                      <span className="s-check-dot">
                        {item.done && <Check size={10} strokeWidth={2.5} />}
                      </span>
                      <span>{item.text}</span>
                    </div>
                  ))}
                </div>

                <div style={{ marginTop: 8, maxWidth: 440 }}>
                  <HStack gap={1.5} align="center">
                    <div style={{ flex: 1 }}>
                      <TextInput
                        label={t.spaces.add}
                        isLabelHidden
                        size="sm"
                        value={newTask}
                        onChange={setNewTask}
                        placeholder={t.spaces.addTaskPlaceholder}
                        onKeyDown={(e: React.KeyboardEvent) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAddTask();
                          }
                        }}
                      />
                    </div>
                    <button
                      type="button"
                      className="s-ghost-action"
                      onClick={handleAddTask}
                    >
                      {t.spaces.add}
                    </button>
                  </HStack>
                </div>
              </section>

              {/* Dia Fanned Linked Docs directly on pure white canvas */}
              <section className="s-space-section">
                <div className="s-kicker" style={{ marginBottom: 6 }}>
                  {t.spaces.artifactsTitle}
                </div>

                {activeSpace.artifacts.length === 0 ? (
                  <div
                    style={{
                      padding: '8px 0',
                      fontSize: 13,
                      color: 'var(--color-text-disabled)',
                    }}
                  >
                    {t.spaces.noArtifacts}
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {activeSpace.artifacts.map((art) => {
                      const isOpen = Boolean(openArtifactIds[art.id]);
                      return (
                        <div key={art.id}>
                          <button
                            type="button"
                            className="s-dia-row"
                            onClick={() => toggleArtifact(art.id)}
                          >
                            <DiaStackGraphic kind={art.kind} count={Math.min(3, art.version + 1)} />
                            <span style={{ minWidth: 0, flex: 1 }}>
                              <span
                                style={{
                                  display: 'flex',
                                  alignItems: 'baseline',
                                  gap: 8,
                                }}
                              >
                                <span className="s-dia-title">{art.title}</span>
                                <span
                                  className="s-num"
                                  style={{ fontSize: 11.5, color: 'var(--color-text-disabled)' }}
                                >
                                  v{art.version}
                                </span>
                              </span>
                              <span className="s-dia-sub" style={{ display: 'block' }}>
                                {art.summary}
                              </span>
                            </span>
                            <span style={{ color: 'var(--color-icon-secondary)' }}>
                              {isOpen ? (
                                <ChevronDown size={14} strokeWidth={1.6} />
                              ) : (
                                <ChevronRight size={14} strokeWidth={1.6} />
                              )}
                            </span>
                          </button>

                          <div className="s-dia-expand" data-open={isOpen ? 'true' : 'false'}>
                            <div>
                              <div className="s-code-nest" style={{ margin: '4px 0 12px' }}>
                                <CodeBlock code={art.content} language="text" />
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      </div>

      <Dialog isOpen={createOpen} onOpenChange={setCreateOpen} width={420}>
        <Layout
          header={<DialogHeader title={t.spaces.dialogTitle} onOpenChange={setCreateOpen} />}
          content={
            <LayoutContent>
              <VStack gap={3}>
                <TextInput
                  label={t.spaces.nameLabel}
                  value={newTitle}
                  onChange={setNewTitle}
                  placeholder={t.spaces.namePlaceholder}
                />
                <TextInput
                  label={t.spaces.subLabel}
                  value={newSubtitle}
                  onChange={setNewSubtitle}
                  placeholder={t.spaces.subPlaceholder}
                />
                <TextArea
                  label={t.spaces.briefLabel}
                  value={newBrief}
                  onChange={setNewBrief}
                  rows={3}
                  placeholder={t.spaces.briefPlaceholder}
                />
              </VStack>
            </LayoutContent>
          }
          footer={
            <LayoutFooter>
              <HStack gap={2} justify="end" width="100%">
                <Button
                  label={t.spaces.cancel}
                  variant="ghost"
                  size="sm"
                  onClick={() => setCreateOpen(false)}
                />
                <Button
                  label={t.spaces.create}
                  variant="primary"
                  size="sm"
                  onClick={handleCreateSpace}
                />
              </HStack>
            </LayoutFooter>
          }
        />
      </Dialog>
    </section>
  );
}
