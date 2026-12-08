'use client';

import { useState } from 'react';
import Sheet from '../Sheet.js';

export default function JoinSheet({ suggestedName, avatars, onJoin, onClose }) {
  const [name, setName] = useState(suggestedName ?? '');
  const [avatar, setAvatar] = useState(avatars[0]);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await onJoin({ name: name.trim(), avatar });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Sheet
      title="Join your table"
      onClose={onClose}
      footer={
        <button className="btn primary block" disabled={busy || !name.trim()} onClick={submit}>
          {busy ? 'Joining…' : 'Join the table'}
        </button>
      }
    >
      <p className="muted">Pick a name your table will see. Everyone adds to one shared cart, and the bill splits itself.</p>
      <label className="field">
        Your name
        <input className="input" value={name} maxLength={20} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="group">
        <div className="group-title">Pick an avatar</div>
        <div className="avatar-grid">
          {avatars.map((a) => (
            <button key={a} className="avatar-pick" aria-pressed={avatar === a} onClick={() => setAvatar(a)}>
              {a}
            </button>
          ))}
        </div>
      </div>
      {error && <p className="banner error">{error}</p>}
    </Sheet>
  );
}