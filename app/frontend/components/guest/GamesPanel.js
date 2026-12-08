'use client';

export default function GamesPanel({ games, joined, busy, onStart, onOpen, onJoin }) {
  if (!games?.enabled) return null;

  if (!games.unlocked) {
    return (
      <section className="box">
        <h3>🎮 Table games</h3>
        <p className="muted">Quick games for your table unlock after your first order. Something to play while the kitchen cooks.</p>
      </section>
    );
  }

  const active = games.active && games.active.endsAt > Date.now() ? games.active : null;
  return (
    <section className="box">
      <h3>🎮 Table games</h3>
      {active ? (
        <button className="btn primary block" onClick={() => onOpen(active.id)}>
          {active.emoji} {active.title} is on. Jump in!
        </button>
      ) : !joined ? (
        <button className="btn block" onClick={onJoin}>Join the table to play</button>
      ) : (
        <div className="game-grid">
          {games.list.map((g) => (
            <button key={g.type} className="game-card" disabled={!g.ok || busy} onClick={() => onStart(g.type)}>
              <span className="game-emoji">{g.emoji}</span>
              <strong>{g.title}</strong>
              <span className="muted">{g.ok ? g.blurb : g.reason}</span>
            </button>
          ))}
        </div>
      )}
      <p className="hint">5 rounds, about 85 seconds. Everyone plays on their own phone.</p>
    </section>
  );
}