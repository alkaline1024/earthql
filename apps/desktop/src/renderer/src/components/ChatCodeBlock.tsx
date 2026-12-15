import { UiLabel } from './LocalizedText';
import { useEffect, useRef, useState } from 'react';
import { errorInfo } from '../api';
import { useApp } from '../store';
import { MaterialIcon } from './MaterialIcon';

export function ChatCodeBlock({ code, language, onOpenSql }: {
  code: string;
  language?: string;
  onOpenSql?: (sql: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(copiedTimer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      clearTimeout(copiedTimer.current);
      setCopied(true);
      copiedTimer.current = setTimeout(() => setCopied(false), 1600);
    } catch (error) {
      clearTimeout(copiedTimer.current);
      setCopied(false);
      useApp.getState().toast('error', errorInfo(error).message);
    }
  }

  return (
    <div className="local-ai-code-block">
      <div className="row local-ai-code-actions">
        {language && <span className="muted small">{language}</span>}
        <span className="spacer" />
        <button type="button" className="btn small ghost" onClick={() => void copy()}>
          {copied
            ? <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <path d="m3 8 3.5 3.5L13 4.5" />
              </svg>
            : <MaterialIcon name="copy" size={13} />}
          <UiLabel>{copied ? 'Copied' : 'Copy'}</UiLabel>
        </button>
        {onOpenSql && (
          <button type="button" className="btn small ghost" onClick={() => onOpenSql(code)}>
            <MaterialIcon name="sql" size={13} />
            Open in new tab
          </button>
        )}
      </div>
      <pre><code>{code}</code></pre>
    </div>
  );
}
