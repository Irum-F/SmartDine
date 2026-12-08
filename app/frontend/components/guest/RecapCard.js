'use client';

import { useState } from 'react';
import Sheet from '../Sheet.js';
import { recapImage } from '../../lib/recapImage.js';

export default function RecapCard({ recap, onClose }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  async function share() {
    setBusy(true);
    setMessage(null);
    try {
      const blob = await recapImage(recap);
      const file = new File([blob], 'smartdine-recap.png', { type: 'image/png' });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: `${recap.tableName} at ${recap.restaurantName}` });
      } else {
        // Laptops and older phones: download the image instead
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = file.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        setMessage('Saved to your downloads.');
      }
    } catch (err) {
      if (err?.name !== 'AbortError') setMessage("Couldn't create the image."); // AbortError = they closed the share menu
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      title="Your table's recap 🎉"
      onClose={onClose}
      footer={
        <button className="btn primary block" disabled={busy} onClick={share}>
          {busy ? 'Making your card…' : 'Share the recap card'}
        </button>
      }
    >
      <div className="recap">
        <p className="eyebrow">{recap.restaurantName}</p>
        <h2>{recap.tableName}</h2>
        <div className="recap-avatars">
          {recap.players.map((p, n) => (
            <span key={n} className="avatar">
              {p.avatar} {p.name}
            </span>
          ))}
        </div>
        <p>
          🍽️ {recap.dishes} dishes{recap.topDish && ` · most ordered: ${recap.topDish.name}`}
        </p>
        {recap.mvp && (
          <p className="recap-mvp">
            🏆 Table MVP: {recap.mvp.avatar} {recap.mvp.name} · {recap.mvp.points} pts
          </p>
        )}
        {recap.games.map((g, n) => (
          <p key={n}>
            {g.emoji} {g.title}: {g.winner.avatar} {g.winner.name}
          </p>
        ))}
        {recap.titles.map((t, n) => (
          <p key={n} className="muted">
            {t.title}: {t.avatar} {t.name}
          </p>
        ))}
      </div>
      {message && <p className="hint">{message}</p>}
    </Sheet>
  );
}