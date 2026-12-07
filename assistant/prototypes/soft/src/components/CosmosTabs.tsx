import React, { useLayoutEffect, useRef, useState } from 'react';

export interface CosmosTabOption<T extends string> {
  value: T;
  label: string;
}

export interface CosmosTabsProps<T extends string> {
  options: CosmosTabOption<T>[];
  value: T;
  onChange: (value: T) => void;
}

/**
 * Cosmos-style silky horizontal sliding pill tabs with measured spring thumb.
 */
export function CosmosTabs<T extends string>({
  options,
  value,
  onChange,
}: CosmosTabsProps<T>) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [thumb, setThumb] = useState<{ x: number; w: number; ready: boolean }>({
    x: 0,
    w: 0,
    ready: false,
  });

  useLayoutEffect(() => {
    const update = () => {
      const btn = btnRefs.current[value];
      if (!btn) return;
      setThumb({ x: btn.offsetLeft, w: btn.offsetWidth, ready: true });
    };
    update();
    const ro = new ResizeObserver(update);
    if (trackRef.current) ro.observe(trackRef.current);
    return () => ro.disconnect();
  }, [value, options.length]);

  return (
    <div ref={trackRef} className="s-cosmos-tabs" role="tablist">
      {thumb.ready && (
        <span
          className="s-cosmos-thumb"
          aria-hidden="true"
          style={{
            width: thumb.w,
            transform: `translateX(${thumb.x}px)`,
          }}
        />
      )}
      {options.map((opt) => (
        <button
          key={opt.value}
          ref={(el) => {
            btnRefs.current[opt.value] = el;
          }}
          type="button"
          role="tab"
          aria-selected={value === opt.value}
          className="s-cosmos-tab"
          data-active={value === opt.value ? 'true' : 'false'}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}
