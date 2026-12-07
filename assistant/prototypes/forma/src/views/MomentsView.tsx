import React, { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/HStack';
import { Markdown } from '@astryxdesign/core/Markdown';
import { FolderPlus, GitBranch, PanelLeft } from 'lucide-react';
import type { MockMoment } from '../data';

export interface MomentsViewProps {
  navCollapsed: boolean;
  onExpandNav: () => void;
  moments: MockMoment[];
  lastCheckNote: string;
  onTriggerExplore: () => void;
  onReact: (id: string, reaction: 'resonated' | 'interesting' | 'noted') => void;
  onToBranch: (moment: MockMoment) => void;
  onToSpace: (moment: MockMoment) => void;
}

const REACTIONS: Array<['resonated' | 'interesting' | 'noted', string]> = [
  ['resonated', '共鸣'],
  ['interesting', '有意思'],
  ['noted', '收到'],
];

export function MomentsView(props: MomentsViewProps) {
  const [exploring, setExploring] = useState(false);

  const handleExplore = () => {
    setExploring(true);
    setTimeout(() => {
      props.onTriggerExplore();
      setExploring(false);
    }, 550);
  };

  return (
    <div className="fa-stage-shell" data-nav-collapsed={props.navCollapsed ? 'true' : 'false'}>
      <section className="fa-plane">
        {props.navCollapsed && (
          <header className="fa-top-bar">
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

        <div className="fa-page-scroll">
          <div className="fa-page-inner">
            <header className="fa-page-head">
              <div>
                <h1 className="fa-page-title">动态</h1>
                <p className="fa-page-sub">{props.lastCheckNote}</p>
              </div>
              <Button
                label={exploring ? '探索中…' : '现在巡检一次'}
                variant="secondary"
                size="sm"
                className="fa-keycap-secondary"
                isDisabled={exploring}
                onClick={handleExplore}
              />
            </header>

            <div className="fa-timeline">
              {props.moments.map((m) => (
                <article key={m.id} className="fa-stream-item">
                  <div className="fa-stream-meta fa-num">
                    <div style={{ color: 'var(--color-text-primary)', fontWeight: 510 }}>
                      {m.dayLabel}
                    </div>
                    <div>{m.createdAt}</div>
                  </div>

                  <div className="fa-stream-axis" aria-hidden="true">
                    <span className="fa-axis-node" />
                  </div>

                  <div className="fa-slab fa-slab-interactive">
                    <span className="fa-stream-cat">{m.category}</span>
                    <h2 className="fa-stream-title">{m.title}</h2>
                    <div className="fa-stream-body">
                      <Markdown>{m.content}</Markdown>
                    </div>

                    <div className="fa-stream-actions">
                      <HStack gap={1} align="center">
                        {REACTIONS.map(([key, label]) => {
                          const isActive = m.reaction === key;
                          return (
                            <button
                              key={key}
                              type="button"
                              className="fa-react-text"
                              data-active={isActive ? 'true' : 'false'}
                              style={
                                !isActive && m.reaction
                                  ? undefined
                                  : undefined
                              }
                              onClick={() => props.onReact(m.id, key)}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </HStack>

                      <div className="fa-stream-secondary">
                        <button
                          type="button"
                          className="fa-micro-btn"
                          onClick={() => props.onToBranch(m)}
                        >
                          <GitBranch size={12} strokeWidth={1.45} />
                          拉支线
                        </button>
                        <button
                          type="button"
                          className="fa-micro-btn"
                          onClick={() => props.onToSpace(m)}
                        >
                          <FolderPlus size={12} strokeWidth={1.45} />
                          收进空间
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
