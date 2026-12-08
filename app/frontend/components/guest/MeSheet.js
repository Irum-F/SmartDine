'use client';

import { useState } from 'react';
import Sheet from '../Sheet.js';
import { normalizePhone } from '../../lib/phone.js';

export default function MeSheet({ me, avatars, onSave, onClose }) {
  const [name, setName] = useState(me.name);
  const [avatar, setAvatar] = useState(me.avatar);
  const [wa, setWa] = useState(me.whatsapp ?? { on: false, phone: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const phone = wa.on ? normalizePhone(wa.phone) : null;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await onSave({ name: name.trim(), avatar, whatsapp: wa.on ? { on: true, phone } : { on: false } });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Sheet
      title="You"
      onClose={onClose}
      footer={
        <button className="btn primary block" disabled={busy || !name.trim() || (wa.on && !phone)} onClick={submit}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      }
    >
      <label className="field">
        Your name
        <input className="input" value={name} maxLength={20} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="group">
        <div className="group-title">Avatar</div>
        <div className="avatar-grid">
          {avatars.map((a) => (
            <button key={a} className="avatar-pick" aria-pressed={avatar === a} onClick={() => setAvatar(a)}>
              {a}
            </button>
          ))}
        </div>
      </div>
      <div className="box">
        <label className="check">
          <input type="checkbox" checked={wa.on} onChange={(e) => setWa((w) => ({ ...w, on: e.target.checked }))} />
          Get a copy of my bill on WhatsApp
        </label>
        {wa.on && (
          <>
            <input
              className="input"
              style={{ width: '100%', marginTop: 8 }}
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="Mobile number, e.g. 98765 43210"
              value={wa.phone}
              onChange={(e) => setWa((w) => ({ ...w, phone: e.target.value }))}
            />
            {wa.phone && !phone && <p className="tag">Please enter a valid mobile number.</p>}
            <p className="hint">The restaurant sends it, with your share, when the table closes. Your number is deleted at that moment.</p>
          </>
        )}
      </div>
      {error && <p className="banner error">{error}</p>}
    </Sheet>
  );
}