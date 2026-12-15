import { materialSymbolPaths } from '../material-symbol-paths';

export type MaterialIconName = keyof typeof materialSymbolPaths;

export function MaterialIcon({ name, size = 14, className }: {
  name: MaterialIconName;
  size?: number;
  className?: string;
}) {
  const { rounded, sharp } = materialSymbolPaths[name];
  const iconClass = name === 'askAi' ? ['ai-icon', className].filter(Boolean).join(' ') : className;
  return <svg className={iconClass} width={size} height={size} viewBox="0 -960 960 960"
    fill="currentColor" aria-hidden="true">
    <path className="classic-glyph" d={sharp} />
    <path className="modern-glyph" d={rounded} />
  </svg>;
}
