'use client';

import { useEffect, useState } from 'react';

const COMPONENTS = [
  ['api', 'Ordering', 'Menus, carts, orders and games'],
  ['database', 'Database', 'Saving orders and tables'],
  ['realtime', 'Live updates', 'Kitchen and table screens updating instantly'],
];

export default function StatusPage() {
  const [data, setData] = useState(null);
  const [unreachable, setUnreachable] = useState(false);

  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        // Plain fetch, not lib/api: a 503 here still has a useful body
        const res = await fetch('/api/status', { cache: 'no-store' });
        const body = await res.json();
        if (alive) {
          setData(body);
          setUnreachable(false);
        }
      } catch {
        if (alive) setUnreachable(true);
      }
    }
    load();
    const timer = setInterval(load, 15_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  const overall = unreachable ? 'down' : data?.status === 'operational' ? 'up' : data ? 'degraded' : 'loading';
  const headline = {
    up: 'All systems operational',
    degraded: 'Some features are having problems',
    down: "SmartDine can't be reached right now",
    loading: 'Checking…',
  }[overall];

  return (
    <main className="status-page">
      <p className="eyebrow">SmartDine</p>
      <h1>System status</h1>
      <div className={`status-banner ${overall}`}>{headline}</div>
      <ul className="status-list">
        {COMPONENTS.map(([key, label, hint]) => {
          const c = unreachable ? { ok: false } : data?.components?.[key];
          return (
            <li key={key}>
              <div>
                <strong>{label}</strong>
                <div className="muted">{hint}</div>
              </div>
              <span className={`status-dot ${c ? (c.ok ? 'up' : 'down') : ''}`}>{c ? (c.ok ? 'Operational' : 'Down') : '…'}</span>
            </li>
          );
        })}
      </ul>
      <p className="hint">
        {data?.checkedAt ? `Last checked ${new Date(data.checkedAt).toLocaleTimeString()}. ` : ''}Refreshes every 15 seconds.
      </p>
    </main>
  );
}