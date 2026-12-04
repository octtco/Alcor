export function formatTime(iso?: string | null): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(iso);
  }
}

export function formatShortTime(iso?: string | null): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function formatBytes(bytes?: number | null): string {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function pct(val?: number | null): string {
  if (val === undefined || val === null || Number.isNaN(Number(val))) return '—';
  return `${(Number(val) * 100).toFixed(1)}%`;
}

export const PRESET_LABELS: Record<string, string> = {
  guarded: '审慎档',
  balanced: '均衡档',
  research: '自由研究档',
};

export function timeGreeting(): string {
  const h = new Date().getHours();
  if (h < 6) return '夜深了，有什么在想的吗？';
  if (h < 12) return '早上好，今天想聊点什么？';
  if (h < 18) return '下午好，随时可以继续。';
  return '晚上好，今天过得怎么样？';
}
