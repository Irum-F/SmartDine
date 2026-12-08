'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Sheet from '../Sheet.js';
import { api, ApiError } from '../../lib/api.js';
import { phaseAt } from '../../lib/gameClock.js';

const keyOf = (phase, index) => `${phase}:${index}`;

function Scoreboard({ rows, meId }) {
  return (
    <ol className="scoreboard">
      {rows.map((s) => (
        <li key={s.playerId} className={s.playerId === meId ? 'mine' : ''}>
          <span>
            {s.avatar} {s.name}
          </span>
          <strong>{s.points}</strong>
        </li>
      ))}
    </ol>
  );
}

export default function GameSheet({ qrToken, gameId, meId, ping, onClose }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const offset = useRef(0); // the server's clock minus this phone's clock
  const lastFetch = useRef(0);

  const load = useCallback(async () => {
    lastFetch.current = Date.now();
    const sentAt = Date.now();
    try {
      const v = await api(`/t/${qrToken}/games/${gameId}`);
      offset.current = v.serverNow - Math.round((sentAt + Date.now()) / 2);
      setView(v);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Can't reach the game. Trying again…");
    }
  }, [qrToken, gameId]);

  useEffect(() => { load(); }, [load]);

  // Ticks the timer four times a second
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);

  // Someone answered: refresh the "answered" count, at most once a second
  useEffect(() => {
    if (ping && Date.now() - lastFetch.current > 1000) load();
  }, [ping, load]);

  const clock = view ? phaseAt(view.timing, now + offset.current) : null;
  const clockKey = clock ? keyOf(clock.phase, clock.index) : null;
  const viewKey = view
    ? keyOf(view.phase, view.round?.index ?? (view.phase === 'finished' ? view.timing.rounds : -1))
    : null;

  // When the clock moves to a new phase, reload: that brings the next question, the reveal or the final scores
  useEffect(() => {
    if (clockKey && clockKey !== viewKey && Date.now() - lastFetch.current > 700) load();
  }, [clockKey, viewKey, now, load]);

  async function answer(choice) {
    if (!view?.round || clock?.phase !== 'answer' || view.round.myChoice || view.round.yours) return;
    const round = view.round.index;
    setView((v) => ({ ...v, round: { ...v.round, myChoice: choice } })); // show the choice straight away
    try {
      await api(`/t/${qrToken}/games/${gameId}/answer`, { method: 'POST', body: { round, choice } });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't send your answer");
      load();
    }
  }

  let content;
  if (!view || !clock) {
    content = <p className="muted">{error ?? 'Loading the game…'}</p>;
  } else if (clock.phase === 'countdown') {
    content = (
      <div className="game-center">
        <div className="game-emoji big">{view.emoji}</div>
        <p className="muted">{view.timing.rounds} rounds · get ready</p>
        <div className="game-count">{Math.max(1, Math.ceil(clock.msLeft / 1000))}</div>
      </div>
    );
  } else if (clock.phase === 'finished') {
    const headline =
      view.phase !== 'finished'
        ? 'Adding up the scores…'
        : view.winners.length
          ? `${view.winners.map((w) => `${w.avatar} ${w.name}`).join(' & ')} win${view.winners.length > 1 ? '' : 's'}!`
          : 'No points this time. Rematch?';
    content = (
      <>
        <div className="game-center">
          <div className="game-emoji big">🏆</div>
          <h3>{headline}</h3>
        </div>
        <Scoreboard rows={view.scoreboard} meId={meId} />
      </>
    );
  } else {
    const r = view.round && view.round.index === clock.index ? view.round : null;
    if (!r) {
      content = <p className="muted">Next round…</p>;
    } else {
      const revealed = clock.phase === 'reveal' && Array.isArray(r.winning);
      let status;
      if (clock.phase === 'answer') {
        status = r.yours
          ? "This one's yours! Watch the others guess."
          : r.myChoice
            ? `Locked in · ${r.answered} answered`
            : `${r.answered} answered`;
      } else if (!revealed) {
        status = "Time's up!";
      } else if (r.myPoints) {
        status = `+${r.myPoints} points`;
      } else {
        status = r.yours ? 'Your dish!' : view.type === 'vote' ? 'Not with the majority this time' : 'Not this time';
      }

      content = (
        <>
          <div className="game-top">
            <span>
              Round {clock.index + 1} of {view.timing.rounds}
            </span>
            <span className="game-timer">{clock.phase === 'answer' ? `${Math.ceil(clock.msLeft / 1000)}s` : ''}</span>
          </div>
          <div className="game-bar">
            <span style={{ width: `${clock.phase === 'answer' ? (clock.msLeft / view.timing.answerMs) * 100 : 0}%` }} />
          </div>
          <h3 className="game-prompt">{r.prompt}</h3>
          <div className="game-options">
            {r.options.map((o) => {
              const classes = ['game-option'];
              if (r.myChoice === o.id) classes.push('picked');
              if (revealed && r.winning.includes(o.id)) classes.push('right');
              if (revealed && r.myChoice === o.id && !r.winning.includes(o.id)) classes.push('wrong');
              return (
                <button
                  key={o.id}
                  className={classes.join(' ')}
                  disabled={clock.phase !== 'answer' || Boolean(r.myChoice) || r.yours}
                  onClick={() => answer(o.id)}
                >
                  <span>{o.label}</span>
                  {revealed && r.counts?.[o.id] ? <span className="game-votes">{r.counts[o.id]}</span> : null}
                </button>
              );
            })}
          </div>
          <p className="game-status">{status}</p>
          {revealed && <Scoreboard rows={view.scoreboard} meId={meId} />}
        </>
      );
    }
  }

  return (
    <Sheet
      title={view ? `${view.emoji} ${view.title}` : 'Table game'}
      onClose={onClose}
      footer={
        <button className="btn block" onClick={onClose}>
          {clock?.phase === 'finished' ? 'Done' : 'Leave the game'}
        </button>
      }
    >
      {content}
      {error && view && <p className="banner error">{error}</p>}
    </Sheet>
  );
}