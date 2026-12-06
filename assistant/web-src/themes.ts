import type { DefinedTheme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import { matchaTheme } from '@astryxdesign/theme-matcha/built';
import { stoneTheme } from '@astryxdesign/theme-stone/built';

export type AstryxThemeSlug = 'haze' | 'neutral' | 'matcha' | 'stone';
export type ColorMode = 'light' | 'dark' | 'system';

/**
 * `skin` 是叠加在 Astryx 主题之上的一层 token 覆盖（见 skin-haze.css），
 * 通过 <html data-pa-skin="..."> 生效。
 */
export const ASTRYX_THEMES: Record<
  AstryxThemeSlug,
  { label: string; subtitle: string; theme: DefinedTheme; skin?: string }
> = {
  haze: {
    label: 'Haze',
    subtitle: '晴雾 · 天蓝与莓果',
    theme: neutralTheme,
    skin: 'haze',
  },
  neutral: {
    label: 'Neutral',
    subtitle: '克制中性灰',
    theme: neutralTheme,
  },
  matcha: {
    label: 'Matcha',
    subtitle: '柔和自然抹茶',
    theme: matchaTheme,
  },
  stone: {
    label: 'Stone',
    subtitle: '温润砂岩板岩',
    theme: stoneTheme,
  },
};

export function loadSavedThemeSlug(): AstryxThemeSlug {
  const raw = localStorage.getItem('pa_astryx_theme_v2');
  if (raw === 'haze' || raw === 'neutral' || raw === 'matcha' || raw === 'stone') return raw;
  return 'haze';
}

export function loadSavedColorMode(): ColorMode {
  const raw = localStorage.getItem('pa_color_mode');
  if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  return 'system';
}
