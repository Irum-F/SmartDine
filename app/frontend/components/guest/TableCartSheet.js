'use client';

import Sheet from '../Sheet.js';

const extras = (l) =>
  [l.variantName, ...(l.modifiers ?? []).map((m) => m.option), l.notes && `"${l.notes}"`].filter(Boolean).join(' · ');

export default function TableCartSheet({ priced, players, meId, money, blocker, sending, retrying, onQty, onSend, onClose }) {
  const playerOf = (id) => players.find((p) => p.id === id);
  const groups = new Map();
  for (const l of priced.lines) {
    const key = String(l.playerId);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(l);
  }
  const ordered = [...groups].sort(([a], [b]) => (a === meId ? -1 : b === meId ? 1 : 0)); // your lines first

  return (
    <Sheet
      title="Table cart"
      onClose={onClose}
      footer={
        <>
          {blocker && <p className="muted">{blocker}</p>}
          <button
            className="btn primary block"
            disabled={Boolean(blocker) || sending || !priced.lines.length || !priced.allOk}
            onClick={() => onSend()}
          >
            {sending ? 'Sending…' : retrying ? 'Retry sending' : `Send table order · ${money(priced.totalMinor)}`}
          </button>
          <p className="hint">Anyone at the table can send it. Everything in the cart goes to the kitchen as one order.</p>
        </>
      }
    >
      {priced.lines.length === 0 && <p className="muted">The cart is empty. Add dishes from the menu.</p>}
      {ordered.map(([playerId, lines]) => {
        const p = playerOf(playerId);
        const mine = playerId === meId;
        return (
          <div key={playerId} className="cart-group">
            <h3>
              {p ? `${p.avatar} ${p.name}` : 'Someone'}
              {mine ? ' (you)' : ''}
            </h3>
            {lines.map((l) => (
              <div key={l.id} className="cart-line">
                <div>
                  <strong>{l.name}</strong>
                  {extras(l) && <div className="muted">{extras(l)}</div>}
                  {l.shared && (
                    <div className="owner">Shared · split {l.sharedWith?.length ? `${l.sharedWith.length} ways` : 'with everyone'}</div>
                  )}
                  {!l.ok && <div className="tag">No longer available{mine ? '. Please remove it.' : ''}</div>}
                </div>
                <div className="cart-right">
                  <span className="price">{l.ok ? money(l.unitPriceMinor * l.qty) : ''}</span>
                  {mine ? (
                    <div className="qty">
                      <button onClick={() => onQty(l, l.qty - 1)} aria-label="One less">−</button>
                      <span>{l.qty}</span>
                      <button onClick={() => onQty(l, l.qty + 1)} aria-label="One more" disabled={!l.ok || l.qty >= 50}>+</button>
                    </div>
                  ) : (
                    <span className="muted">×{l.qty}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        );
      })}
      <div className="total">
        <span>Total</span>
        <span>{money(priced.totalMinor)}</span>
      </div>
    </Sheet>
  );
}