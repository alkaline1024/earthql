export const APP_FONT_SIZES = [12, 13, 14, 15, 16] as const;
export type AppFontSize = (typeof APP_FONT_SIZES)[number];

export const APP_FONT_WEIGHTS = [300, 400, 500, 600, 700] as const;
export type AppFontWeight = (typeof APP_FONT_WEIGHTS)[number];

export const APP_FONT_FAMILIES = {
  system: null,
  arial: 'Arial, "Sukhumvit Set", Thonburi, sans-serif',
  verdana: 'Verdana, "Sukhumvit Set", Thonburi, sans-serif',
  tahoma: 'Tahoma, "Sukhumvit Set", Thonburi, sans-serif',
  georgia: 'Georgia, "Sukhumvit Set", Thonburi, serif',
} as const;
export type AppFontFamily = keyof typeof APP_FONT_FAMILIES | 'custom';
export const MAX_FONT_FAMILY_LENGTH = 120;

export interface AppFont {
  size: AppFontSize;
  weight: AppFontWeight;
  family: AppFontFamily;
  customFamily?: string;
}

export const APP_FONT_KEY = 'earthql.appFont';
export const DEFAULT_APP_FONT: AppFont = { size: 13, family: 'system', weight: 400 };

export function readAppFont(raw: string | null): AppFont {
  try {
    const value = JSON.parse(raw ?? 'null') as Partial<AppFont> | null;
    const size = value?.size;
    const weight = value?.weight;
    const family = value?.family;
    const customFamily = normalizeFontFamily(value?.customFamily);
    return {
      weight: weight !== undefined && APP_FONT_WEIGHTS.includes(weight) ? weight : DEFAULT_APP_FONT.weight,
      size: size !== undefined && APP_FONT_SIZES.includes(size) ? size : DEFAULT_APP_FONT.size,
      family: typeof family === 'string' && (family === 'custom' || Object.hasOwn(APP_FONT_FAMILIES, family))
        ? family : DEFAULT_APP_FONT.family,
      ...(customFamily ? { customFamily } : {}),
    };
  } catch {
    return DEFAULT_APP_FONT;
  }
}

function normalizeFontFamily(value: unknown): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_FONT_FAMILY_LENGTH) : '';
}

export function appFontStack(font: AppFont): string | null {
  if (font.family !== 'custom') return APP_FONT_FAMILIES[font.family];
  const name = normalizeFontFamily(font.customFamily);
  if (!name) return null;
  // Treat the entire input as one literal family name and keep the system fallback.
  return `"${name.replace(/[\\"]/g, '\\$&')}", var(--system-font)`;
}

export function applyAppFont(font: AppFont) {
  if (typeof document === 'undefined') return;
  const { style } = document.documentElement;
  style.setProperty('--app-font-weight', String(font.weight));
  style.setProperty('--app-font-scale', String(font.size / DEFAULT_APP_FONT.size));
  const family = appFontStack(font);
  if (family) style.setProperty('--app-font-family', family);
  else style.removeProperty('--app-font-family');
}
