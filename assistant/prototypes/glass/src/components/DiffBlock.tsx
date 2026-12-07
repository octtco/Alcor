import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type { Locale } from '../data';

export function DiffBlock({
  filename,
  lang,
  lines,
  locale,
}: {
  filename: string;
  lang: string;
  lines: string[];
  locale: Locale;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    try {
      navigator.clipboard?.writeText(lines.join('\n'));
    } catch {
      // ignore
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="g-diff-box">
      <div className="g-diff-head">
        <span>
          {filename} ({lang})
        </span>
        <button type="button" className="g-micro-btn" onClick={handleCopy}>
          {copied ? <Check size={12} strokeWidth={1.8} /> : <Copy size={12} strokeWidth={1.6} />}
          <span>{copied ? (locale === 'en' ? 'Copied' : '已复制') : locale === 'en' ? 'Copy' : '复制'}</span>
        </button>
      </div>
      <pre className="g-diff-lines">
        {lines.map((line, idx) => {
          const isDel = line.startsWith('-');
          const isAdd = line.startsWith('+');
          return (
            <code
              key={idx}
              className={`g-diff-line${isDel ? ' is-del' : isAdd ? ' is-add' : ''}`}
            >
              {line}
            </code>
          );
        })}
      </pre>
    </div>
  );
}
