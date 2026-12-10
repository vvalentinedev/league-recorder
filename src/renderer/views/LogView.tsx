import { useEffect, useRef } from 'react';
import type { ServiceGuiEvent } from '../../gui/protocol.js';

export function LogView({ logs }: { logs: ServiceGuiEvent[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  // Follow new lines unless the user scrolled up to read.
  useEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [logs]);

  return (
    <div
      className="log"
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      {logs.length === 0 && <div className="muted">Nothing logged yet.</div>}
      {logs.map((e, i) => (
        <div key={i} className={`log-line kind-${e.kind}`}>
          <span className="log-time">{e.at.slice(11, 19)}</span>
          <span className="log-kind">{e.kind}</span>
          <span className="log-msg">{e.message}</span>
        </div>
      ))}
    </div>
  );
}
