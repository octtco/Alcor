import React, { useMemo, useState } from 'react';
import { Button, ScrollArea, SegmentedControl } from 'glisse';
import type { Locale, PulseItem } from '../data';

export interface PulseViewProps {
  locale: Locale;
  items: PulseItem[];
  lastCheckTime: string;
  onReact: (id: string, reaction: 'more' | 'noted') => void;
  onBranchFromPulse: (item: PulseItem) => void;
  onOpenApproval: (approvalId: string) => void;
  onOpenSpace: (spaceId: string) => void;
  onCheckNow: () => void;
}

export function PulseView(props: PulseViewProps) {
  const { locale } = props;
  const [filter, setFilter] = useState<'all' | 'reading' | 'organize' | 'quiet'>('all');
  const [checking, setChecking] = useState(false);

  const visible =
    filter === 'all' ? props.items : props.items.filter((i) => i.kind === filter);

  const grouped = useMemo(() => {
    const out: Array<{ day: string; list: PulseItem[] }> = [];
    for (const item of visible) {
      const hit = out.find((g) => g.day === item.day);
      if (hit) hit.list.push(item);
      else out.push({ day: item.day, list: [item] });
    }
    return out;
  }, [visible]);

  const handleCheck = () => {
    setChecking(true);
    window.setTimeout(() => {
      props.onCheckNow();
      setChecking(false);
    }, 450);
  };

  return (
    <ScrollArea bar={64} className="g-scroll-root">
      <div className="g-page-column">
        <div className="g-section-head">
          <div>
            <h1 className="g-h1">{locale === 'en' ? 'Pulse' : '动态'}</h1>
            <p className="g-subtitle g-num">
              {locale === 'en'
                ? `Quiet watch active, last checked at ${props.lastCheckTime}`
                : `静默巡检运行中，上次检查 ${props.lastCheckTime}`}
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <SegmentedControl
              aria-label={locale === 'en' ? 'Filter pulse' : '筛选动态'}
              size="sm"
              items={[
                { value: 'all', label: locale === 'en' ? 'All' : '全部' },
                { value: 'reading', label: locale === 'en' ? 'Reading' : '阅读' },
                { value: 'organize', label: locale === 'en' ? 'Organized' : '整理' },
                { value: 'quiet', label: locale === 'en' ? 'Quiet' : '记录' },
              ]}
              value={filter}
              onValueChange={(v) => setFilter(v as typeof filter)}
            />
            <Button size="sm" variant="glass" loading={checking} onClick={handleCheck}>
              {locale === 'en' ? 'Check now' : '巡检一次'}
            </Button>
          </div>
        </div>

        {grouped.map((group) => (
          <section key={group.day} className="g-day-section">
            <h2 className="g-day-heading">{group.day}</h2>

            {group.list.map((item) => {
              if (item.kind === 'quiet') {
                return (
                  <div key={item.id} className="g-pulse-quiet">
                    <span>
                      {item.title} — {item.body}
                    </span>
                    <span className="g-num" style={{ flexShrink: 0 }}>
                      {item.time}
                    </span>
                  </div>
                );
              }

              if (item.kind === 'reading') {
                return (
                  <article key={item.id} className="g-pulse-featured">
                    <div className="g-pulse-meta-row">
                      <span className="g-tag-plain">{item.kindLabel}</span>
                      <span className="g-tag-muted g-num">{item.time}</span>
                    </div>
                    <h3 className="g-h2">{item.title}</h3>
                    <p className="g-body-copy">{item.body}</p>
                    <div className="g-pulse-actions">
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="g-micro-btn"
                          data-active={item.reaction === 'more' ? 'true' : 'false'}
                          onClick={() => props.onReact(item.id, 'more')}
                        >
                          {locale === 'en' ? 'More like this' : '多看这类'}
                        </button>
                        <button
                          type="button"
                          className="g-micro-btn"
                          data-active={item.reaction === 'noted' ? 'true' : 'false'}
                          onClick={() => props.onReact(item.id, 'noted')}
                        >
                          {locale === 'en' ? 'Got it' : '知道了'}
                        </button>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="g-micro-btn"
                          onClick={() => props.onBranchFromPulse(item)}
                        >
                          {locale === 'en' ? 'Open branch' : '拉出旁聊'}
                        </button>
                        {item.linkedApprovalId && (
                          <button
                            type="button"
                            className="g-micro-btn"
                            data-active="true"
                            onClick={() => props.onOpenApproval(item.linkedApprovalId!)}
                          >
                            {locale === 'en' ? 'Review draft' : '查看提案'}
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              }

              return (
                <article key={item.id} className="g-pulse-row">
                  <div className="g-pulse-meta-row">
                    <span className="g-tag-muted">{item.kindLabel}</span>
                    <span className="g-tag-muted g-num">{item.time}</span>
                  </div>
                  <h3 className="g-h2" style={{ fontSize: 15 }}>
                    {item.title}
                  </h3>
                  <p className="g-body-copy">{item.body}</p>
                  <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
                    <button
                      type="button"
                      className="g-micro-btn"
                      onClick={() => props.onBranchFromPulse(item)}
                    >
                      {locale === 'en' ? 'Open branch' : '拉出旁聊'}
                    </button>
                    {item.linkedSpaceId && (
                      <button
                        type="button"
                        className="g-micro-btn"
                        onClick={() => props.onOpenSpace(item.linkedSpaceId!)}
                      >
                        {locale === 'en' ? 'Open space' : '打开空间'}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </section>
        ))}
      </div>
    </ScrollArea>
  );
}
