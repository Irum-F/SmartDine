'use client';

import { useState } from 'react';

export default function BillPanel({ bill, players, meId, money, onPaid }) {
  const [mode, setMode] = useState('byItem');
  if (!bill || !players.length || !bill.totalMinor) return null;

  const rows = bill[mode];
  const me = players.find((p) => p.id === meId);
  const mine = rows.find((r) => r.playerId === meId);

  return (
    <section className="box">
      <h3>Split the bill</h3>
      <div className="segmented" role="tablist">
        <button role="tab" aria-selected={mode === 'byItem'} onClick={() => setMode('byItem')}>By what you ordered</button>
        <button role="tab" aria-selected={mode === 'even'} onClick={() => setMode('even')}>Split evenly</button>
      </div>
      <ul className="bill-list">
        {rows.map((r) => {
          const p = players.find((x) => x.id === r.playerId);
          return (
            <li key={r.playerId} className={r.playerId === meId ? 'mine' : ''}>
              <span>
                {p?.avatar} {p?.name ?? 'Guest'}
                {r.playerId === meId ? ' (you)' : ''}
              </span>
              <span>
                {money(r.amountMinor)} {p?.paid && <span className="pill live">paid</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {mode === 'byItem' && bill.unassignedMinor > 0 && (
        <p className="hint">{money(bill.unassignedMinor)} ordered through the waiter is split evenly between everyone.</p>
      )}
      <div className="total">
        <span>Table total</span>
        <span>{money(bill.totalMinor)}</span>
      </div>
      {me && mine && (
        <button className={`btn block ${me.paid ? '' : 'primary'}`} onClick={() => onPaid(!me.paid)}>
          {me.paid ? `Paid ${money(mine.amountMinor)} ✓ (tap to undo)` : `I've paid my ${money(mine.amountMinor)}`}
        </button>
      )}
      <p className="hint">Paying separately? Each person can pay their share to the restaurant's UPI QR, then tap "I've paid" so the table can see.</p>
    </section>
  );
}