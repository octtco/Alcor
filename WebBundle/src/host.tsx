import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  DEFAULT_CARD_MESSAGES,
  InlineCardMessage,
  ZH_CARD_MESSAGES,
} from "simple-intelligent-ui/react";
import {
  parseReply,
  type CardActionRequest,
  type CardState,
} from "simple-intelligent-ui";
import "simple-intelligent-ui/styles.css";
import "./mori-theme.css";

interface MoriSiuHostProps {
  text: string;
  streaming: boolean;
  records?: Record<string, CardState>;
  theme: "light" | "dark";
  accentHex?: string;
  locale: "zh" | "en";
  fontSize?: number;
  disabledReason?: string;
  mode?: "inline" | "expanded";
}

interface NativeActionOutcome {
  ok: boolean;
  message?: string;
  conflictRecord?: CardState;
}

interface WebKitHandlers {
  siuReady?: { postMessage: (v: unknown) => void };
  siuHeight?: { postMessage: (v: unknown) => void };
  siuValuesChange?: { postMessage: (v: unknown) => void };
  siuAction?: { postMessage: (v: unknown) => void };
  siuOpenUrl?: { postMessage: (v: unknown) => void };
  siuOpenImage?: { postMessage: (v: unknown) => void };
  siuExpand?: { postMessage: (v: unknown) => void };
}

function webkitHandlers(): WebKitHandlers | undefined {
  return (window as unknown as { webkit?: { messageHandlers?: WebKitHandlers } }).webkit?.messageHandlers;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace(/^#/, "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return `rgba(91, 110, 225, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

const pendingActions = new Map<string, { resolve: (outcome: NativeActionOutcome) => void; timer: number }>();
let actionCounter = 0;
const ACTION_TIMEOUT_MS = 15_000;

function applyThemeToDocument(theme: "light" | "dark", accentHex?: string, fontSize?: number, mode?: "inline" | "expanded") {
  const html = document.documentElement;
  if (theme === "dark") {
    html.classList.add("dark");
    html.setAttribute("data-theme", "dark");
  } else {
    html.classList.remove("dark");
    html.setAttribute("data-theme", "light");
  }

  document.body.classList.toggle("mori-expanded", mode === "expanded");
  document.body.classList.toggle("mori-inline", mode !== "expanded");

  if (accentHex && /^#[0-9a-fA-F]{6}$/.test(accentHex.trim())) {
    const clean = accentHex.trim();
    html.style.setProperty("--siu-accent", clean);
    html.style.setProperty("--siu-control", clean);
    html.style.setProperty("--siu-slider-fill", clean);
    html.style.setProperty("--siu-focus", hexToRgba(clean, 0.32));
  }
  if (typeof fontSize === "number" && Number.isFinite(fontSize) && fontSize >= 12 && fontSize <= 22) {
    html.style.setProperty("--siu-fs-base", `${fontSize}px`);
    html.style.setProperty("--siu-fs-reading", `${fontSize}px`);
  }
}

function measureContentHeight(rootEl: HTMLElement | null): { height: number; hasOverlay: boolean } {
  const rootHeight = rootEl ? Math.ceil(rootEl.getBoundingClientRect().height + 6) : 0;
  let maxBottom = rootHeight;
  let hasOverlay = false;

  // Include open portaled dropdown menus / mobile sheets so inline WKWebView expands cleanly.
  const overlays = document.body.querySelectorAll<HTMLElement>(
    '[data-siu-part="menu"], [data-siu-part="sheet"], [data-siu-part="tooltip"], [role="listbox"], [role="dialog"]'
  );
  for (const el of overlays) {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      hasOverlay = true;
      maxBottom = Math.max(maxBottom, Math.ceil(rect.bottom + 16), Math.ceil(rect.height + 32));
    }
  }
  return { height: Math.max(44, maxBottom), hasOverlay };
}

function HostApp() {
  const [props, setProps] = useState<MoriSiuHostProps>({
    text: "",
    streaming: false,
    records: {},
    theme: "light",
    locale: "zh",
    mode: "inline",
  });
  const rootRef = useRef<HTMLDivElement | null>(null);
  const lastReportedHeight = useRef<number>(0);
  const lastReportedOverlay = useRef<boolean>(false);
  const propsRef = useRef(props);
  propsRef.current = props;

  const reportHeight = useCallback(() => {
    if (propsRef.current.mode === "expanded") return;
    const { height, hasOverlay } = measureContentHeight(rootRef.current);
    if (Math.abs(height - lastReportedHeight.current) > 1 || hasOverlay !== lastReportedOverlay.current) {
      lastReportedHeight.current = height;
      lastReportedOverlay.current = hasOverlay;
      webkitHandlers()?.siuHeight?.postMessage({ height, hasOverlay });
    }
  }, []);

  useEffect(() => {
    applyThemeToDocument(props.theme, props.accentHex, props.fontSize, props.mode);
    const raf = requestAnimationFrame(reportHeight);
    const t1 = window.setTimeout(reportHeight, 120);
    const t2 = window.setTimeout(reportHeight, 400);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [props, reportHeight]);

  useEffect(() => {
    const hostApi = {
      setProps(next: Partial<MoriSiuHostProps>) {
        setProps((prev) => ({
          ...prev,
          ...next,
          records: next.records !== undefined ? next.records : prev.records,
        }));
      },
      resolveAction(requestId: string, outcome: NativeActionOutcome) {
        const entry = pendingActions.get(requestId);
        if (!entry) return;
        window.clearTimeout(entry.timer);
        pendingActions.delete(requestId);
        entry.resolve(outcome);
      },
      measure() {
        reportHeight();
      },
    };
    (window as unknown as { __moriSiuHost?: typeof hostApi }).__moriSiuHost = hostApi;
    webkitHandlers()?.siuReady?.postMessage({ ready: true });
    return () => {
      for (const [, entry] of pendingActions) {
        window.clearTimeout(entry.timer);
        entry.resolve({ ok: false, message: "Cancelled" });
      }
      pendingActions.clear();
    };
  }, [reportHeight]);

  useEffect(() => {
    const rootEl = rootRef.current;
    if (!rootEl) return;

    let pendingRaf: number | null = null;
    const scheduleMeasure = () => {
      if (pendingRaf !== null) return;
      pendingRaf = requestAnimationFrame(() => {
        pendingRaf = null;
        reportHeight();
      });
    };

    const ro = new ResizeObserver(scheduleMeasure);
    ro.observe(rootEl);

    const mo = new MutationObserver(scheduleMeasure);
    mo.observe(document.body, { childList: true, subtree: true, attributes: true });

    return () => {
      if (pendingRaf !== null) cancelAnimationFrame(pendingRaf);
      ro.disconnect();
      mo.disconnect();
    };
  }, [reportHeight]);

  // In inline mode, activating a rendered Mermaid diagram opens our full-size native SwiftUI sheet
  // instead of a clipped inline modal.
  useEffect(() => {
    if (props.mode === "expanded") return;
    const expandIfMermaidTrigger = (ev: Event) => {
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      const diagramTrigger = target.closest<HTMLElement>(".siu-mmd-entry.is-interactive");
      if (diagramTrigger && !target.closest("button, a, input, textarea, select")) {
        ev.preventDefault();
        ev.stopPropagation();
        webkitHandlers()?.siuExpand?.postMessage({ text: propsRef.current.text });
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Enter" || ev.key === " ") expandIfMermaidTrigger(ev);
    };
    document.addEventListener("click", expandIfMermaidTrigger, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("click", expandIfMermaidTrigger, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [props.mode]);

  // Map card index -> digest from current text so handlers always pass exact digest to backend.
  const digestByCardIndex = useMemo(() => {
    const digests: string[] = [];
    if (!props.text) return digests;
    try {
      for (const seg of parseReply(props.text, { streaming: props.streaming }).segments) {
        if (seg.type === "card") digests.push(seg.digest);
      }
    } catch {
      // ignore parse fallback
    }
    return digests;
  }, [props.text, props.streaming]);

  const handleValuesChange = useCallback(
    (delta: Record<string, unknown>, meta: { cardIndex: number }) => {
      const digest = digestByCardIndex[meta.cardIndex];
      if (!digest) return;
      const existing = propsRef.current.records?.[digest];
      webkitHandlers()?.siuValuesChange?.postMessage({
        digest,
        cardIndex: meta.cardIndex,
        values: delta,
        version: existing?.version,
      });
    },
    [digestByCardIndex]
  );

  const handleAction = useCallback(
    (req: CardActionRequest, meta: { cardIndex: number }) => {
      const digest = digestByCardIndex[meta.cardIndex];
      if (!digest) {
        return Promise.resolve({ ok: false, message: propsRef.current.locale === "zh" ? "卡片定位缺失" : "Missing card digest" });
      }
      const existing = propsRef.current.records?.[digest];
      const requestId = `act_${++actionCounter}_${Date.now()}`;
      return new Promise<NativeActionOutcome>((resolve) => {
        const timer = window.setTimeout(() => {
          const entry = pendingActions.get(requestId);
          if (!entry) return;
          pendingActions.delete(requestId);
          entry.resolve({
            ok: false,
            message: propsRef.current.locale === "zh" ? "操作响应超时，请稍后重试" : "Action timed out, please try again",
          });
        }, ACTION_TIMEOUT_MS);
        pendingActions.set(requestId, { resolve, timer });
        webkitHandlers()?.siuAction?.postMessage({
          requestId,
          digest,
          cardIndex: meta.cardIndex,
          req: {
            ...req,
            version: existing?.version ?? req.version,
          },
        });
      });
    },
    [digestByCardIndex]
  );

  const handleOpenUrl = useCallback((url: string) => {
    webkitHandlers()?.siuOpenUrl?.postMessage({ url });
  }, []);

  const handleOpenImage = useCallback((gallery: Array<{ src: string; alt?: string }>, index: number) => {
    webkitHandlers()?.siuOpenImage?.postMessage({
      urls: gallery.map((item) => item.src),
      alts: gallery.map((item) => item.alt ?? ""),
      index,
    });
  }, []);

  if (!props.text) return <div ref={rootRef} className="mori-siu-root" />;

  return (
    <div ref={rootRef} className="mori-siu-root">
      <InlineCardMessage
        text={props.text}
        streaming={props.streaming}
        records={props.records}
        disabledReason={props.disabledReason}
        messages={props.locale === "zh" ? ZH_CARD_MESSAGES : DEFAULT_CARD_MESSAGES}
        mermaid={{ controls: props.mode === "expanded" }}
        onValuesChange={handleValuesChange}
        onAction={handleAction}
        onOpenUrl={handleOpenUrl}
        onOpenImage={handleOpenImage}
      />
    </div>
  );
}

const mountEl = document.getElementById("root");
if (mountEl) {
  createRoot(mountEl).render(<HostApp />);
}
