'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';

export default function GamesToggle() {
  const [enabled, setEnabled] = useState(null); // null while loading
  const [error, setError] = useState(null);

  useEffect(() => {
    api('/admin/games')
      .then((r) => setEnabled(r.enabled))
      .catch(() => setError("Couldn't load the games setting."));
  }, []);

  async function change(next) {
    setEnabled(next);
    setError(null);
    try {
      const r = await api('/admin/games', { method: 'PUT', body: { enabled: next } });
      setEnabled(r.enabled);
    } catch {
      setEnabled(!next);
      setError("Couldn't save. Please try again.");
    }
  }

  return (
    <div className="box">
      <h3>🎮 Table games</h3>
      <label className="check">
        <input type="checkbox" disabled={enabled === null} checked={Boolean(enabled)} onChange={(e) => change(e.target.checked)} />
        Let guests play short games after their table orders
      </label>
      <p className="hint">
        Four 85-second games: Food Trivia, Guess the Price, Who Ordered It? and Who Would…? Guests see them only after their first
        order. Changes reach phones within 30 seconds, and a game that's already running finishes.
      </p>
      {error && <p className="banner error">{error}</p>}
    </div>
  );
}