import { useRef } from 'react';
import { useAppMessage } from '../app-language';
import { MIN_SIDEBAR_WIDTH, useApp } from '../store';

export function SidebarResizeHandle({ onCollapse }: { onCollapse?: () => void }) {
  const text = useAppMessage();
  const start = useRef<{ x: number; width: number } | null>(null);
  return <div className="sidebar-resize-handle" role="separator" aria-label={text('sidebarResizeHandle.resizeSidebar')} aria-orientation="vertical"
    onPointerDown={(event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      start.current = { x: event.clientX, width: useApp.getState().sidebarWidth };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={(event) => {
      if (!start.current) return;
      useApp.getState().setSidebarWidth(start.current.width + event.clientX - start.current.x);
    }}
    onPointerUp={(event) => {
      const drag = start.current;
      start.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      if (onCollapse && drag && event.clientX < drag.x && drag.width + event.clientX - drag.x <= MIN_SIDEBAR_WIDTH) {
        useApp.getState().setSidebarWidth(drag.width);
        onCollapse();
      }
    }}
    onPointerCancel={() => { start.current = null; }}
    onLostPointerCapture={() => { start.current = null; }}
  />;
}
