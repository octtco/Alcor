import React, { useEffect, useRef } from 'react';

export type AtmosphereId = 'limestone' | 'mist' | 'obsidian';

/**
 * Renders a calm, gallery-grade architectural light field on a same-origin
 * HTML5 canvas marked with `data-glisse-backdrop`.
 *
 * Why a real <canvas>? Per Glisse's backdrop contract, marking a canvas with
 * `data-glisse-backdrop` allows Liquid Glass surfaces (Sidebar, Toolbar,
 * Composer, SegmentedControl, Modal) to sample real pixel buffers and produce
 * authentic rim refraction across Chromium, Safari, and Firefox — without
 * noisy gradients or cheesy wallpaper clichés.
 */
export function AmbientBackdrop({ atmosphere }: { atmosphere: AtmosphereId }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const draw = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(window.innerWidth, 1);
      const h = Math.max(window.innerHeight, 1);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (atmosphere === 'obsidian') {
        // Deep architectural obsidian with refined indigo-slate & warm-graphite optical pools
        const base = ctx.createLinearGradient(0, 0, w, h);
        base.addColorStop(0, '#0c0d11');
        base.addColorStop(0.5, '#090a0d');
        base.addColorStop(1, '#0e0d12');
        ctx.fillStyle = base;
        ctx.fillRect(0, 0, w, h);

        const orbs: Array<[number, number, number, string, string]> = [
          [w * 0.14, h * 0.16, Math.max(w, h) * 0.48, 'rgba(72, 108, 178, 0.24)', 'rgba(72, 108, 178, 0)'],
          [w * 0.84, h * 0.12, Math.max(w, h) * 0.42, 'rgba(136, 106, 172, 0.18)', 'rgba(136, 106, 172, 0)'],
          [w * 0.56, h * 0.92, Math.max(w, h) * 0.46, 'rgba(178, 134, 96, 0.14)', 'rgba(178, 134, 96, 0)'],
          [w * 0.08, h * 0.85, Math.max(w, h) * 0.36, 'rgba(84, 132, 176, 0.16)', 'rgba(84, 132, 176, 0)'],
        ];
        for (const [cx, cy, r, c0, c1] of orbs) {
          const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
          g.addColorStop(0, c0);
          g.addColorStop(1, c1);
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, w, h);
        }
      } else if (atmosphere === 'mist') {
        // Scandinavian glasshouse: luminous silver-white plane with crisp slate-sky refraction bands
        const base = ctx.createLinearGradient(0, 0, w, h);
        base.addColorStop(0, '#eef2f7');
        base.addColorStop(0.45, '#f6f8fb');
        base.addColorStop(1, '#edf0f5');
        ctx.fillStyle = base;
        ctx.fillRect(0, 0, w, h);

        const orbs: Array<[number, number, number, string, string]> = [
          [w * 0.12, h * 0.14, Math.max(w, h) * 0.5, 'rgba(132, 168, 218, 0.34)', 'rgba(132, 168, 218, 0)'],
          [w * 0.86, h * 0.16, Math.max(w, h) * 0.42, 'rgba(164, 174, 212, 0.24)', 'rgba(164, 174, 212, 0)'],
          [w * 0.48, h * 0.94, Math.max(w, h) * 0.46, 'rgba(148, 178, 214, 0.22)', 'rgba(148, 178, 214, 0)'],
          [w * 0.06, h * 0.82, Math.max(w, h) * 0.34, 'rgba(182, 168, 198, 0.2)', 'rgba(182, 168, 198, 0)'],
        ];
        for (const [cx, cy, r, c0, c1] of orbs) {
          const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
          g.addColorStop(0, c0);
          g.addColorStop(1, c1);
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, w, h);
        }
      } else {
        // Limestone (default): warm sun-washed gallery travertine & silver sky zenith
        const base = ctx.createLinearGradient(0, 0, w, h);
        base.addColorStop(0, '#f3efe9');
        base.addColorStop(0.42, '#f8f7f5');
        base.addColorStop(1, '#efece8');
        ctx.fillStyle = base;
        ctx.fillRect(0, 0, w, h);

        const orbs: Array<[number, number, number, string, string]> = [
          [w * 0.11, h * 0.12, Math.max(w, h) * 0.48, 'rgba(206, 176, 146, 0.34)', 'rgba(206, 176, 146, 0)'],
          [w * 0.88, h * 0.1, Math.max(w, h) * 0.42, 'rgba(154, 176, 206, 0.26)', 'rgba(154, 176, 206, 0)'],
          [w * 0.54, h * 0.96, Math.max(w, h) * 0.44, 'rgba(214, 186, 160, 0.24)', 'rgba(214, 186, 160, 0)'],
          [w * 0.06, h * 0.84, Math.max(w, h) * 0.36, 'rgba(176, 162, 188, 0.18)', 'rgba(176, 162, 188, 0)'],
        ];
        for (const [cx, cy, r, c0, c1] of orbs) {
          const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
          g.addColorStop(0, c0);
          g.addColorStop(1, c1);
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, w, h);
        }
      }
    };

    draw();
    window.addEventListener('resize', draw);
    return () => window.removeEventListener('resize', draw);
  }, [atmosphere]);

  return (
    <canvas
      ref={canvasRef}
      data-glisse-backdrop=""
      className="g-backdrop-canvas"
      aria-hidden="true"
    />
  );
}
