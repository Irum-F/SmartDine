'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import ItemSheet from '../../../components/ItemSheet.js';
import Sheet from '../../../components/Sheet.js';
import BillPanel from '../../../components/guest/BillPanel.js';
import JoinSheet from '../../../components/guest/JoinSheet.js';
import MeSheet from '../../../components/guest/MeSheet.js';
import TableCartSheet from '../../../components/guest/TableCartSheet.js';
import GamesPanel from '../../../components/guest/GamesPanel.js';
import GameSheet from '../../../components/guest/GameSheet.js';
import RecapCard from '../../../components/guest/RecapCard.js';
import { api, ApiError } from '../../../lib/api.js';
import { priceCart } from '../../../lib/cart.js';
import { formatMoney } from '../../../lib/money.js';
import { load, save } from '../../../lib/storage.js';

const STATUS_LABEL = {
  placed: 'Sent to the kitchen',
  cooking: 'Being prepared',
  ready: 'Ready, on its way',
  served: 'Served',
  cancelled: 'Cancelled',
};
const PAYMENT_LABEL = { upi: 'UPI', cash: 'cash', card: 'card', other: 'another method' };

const isNewer = (current, incoming) => !current || new Date(incoming.updatedAt) >= new Date(current.updatedAt);
const describeLine = (l) =>
  [l.variantName, ...(l.modifiers ?? []).map((m) => m.option), l.notes && `"${l.notes}"`].filter(Boolean).join(' · ');
// The API's exact reason, e.g. "Use letters, numbers and spaces only"
const reason = (err) =>
  err instanceof ApiError
    ? (Array.isArray(err.details) && err.details[0]?.message) || err.message
    : "Couldn't reach the restaurant. Please try again.";

// Matches the dietary tags "veg" and "non-veg"
function DietMark({ dietary }) {
  if (dietary?.includes('veg')) return <span className="diet veg" role="img" aria-label="Vegetarian" />;
  if (dietary?.includes('non-veg')) return <span className="diet nonveg" role="img" aria-label="Non-vegetarian" />;
  return null;
}

export default function GuestApp({ qrToken }) {
  const keys = useMemo(() => ({ mine: `sd_mine_${qrToken}`, pending: `sd_send_${qrToken}` }), [qrToken]);

  const [data, setData] = useState(null); // menu and restaurant
  const [table, setTable] = useState(null); // players, cart and bill while the table is open
  const [fatal, setFatal] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [orders, setOrders] = useState(() => new Map());
  const [mine, setMine] = useState([]); // orders sent from this phone (only these can be cancelled here)
  const [pending, setPending] = useState(null); // { key, lineIds } of a send whose result we don't know
  const [restored, setRestored] = useState(false);
  const [sheetItem, setSheetItem] = useState(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);
  const [meOpen, setMeOpen] = useState(false);
  const [pendingAdd, setPendingAdd] = useState(null); // a dish chosen before joining
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState(null);
  const [closedInfo, setClosedInfo] = useState(null);
  const [priceChange, setPriceChange] = useState(null);
  const [cooldown, setCooldown] = useState({});
  const [gameId, setGameId] = useState(null); // the game open on this phone
  const [gamePing, setGamePing] = useState(0); // goes up when someone answers, so the open game refreshes
  const [starting, setStarting] = useState(false);
  const [recap, setRecap] = useState(null);
  const tableRef = useRef(null);
  tableRef.current = table;

  useEffect(() => {
    setMine(load(keys.mine, []));
    setPending(load(keys.pending, null));
    setRestored(true);
  }, [keys]);
  useEffect(() => { if (restored) save(keys.mine, mine); }, [restored, keys, mine]);
  useEffect(() => { if (restored) save(keys.pending, pending); }, [restored, keys, pending]);

  const upsertOrder = useCallback(
    (o) =>
      setOrders((prev) => {
        if (!isNewer(prev.get(o.id), o)) return prev;
        const next = new Map(prev);
        next.set(o.id, o);
        return next;
      }),
    []
  );

  const loadTableState = useCallback(async () => {
    try {
      setTable(await api(`/t/${qrToken}/table`));
    } catch {
      // the next event or the 30-second poll tries again
    }
  }, [qrToken]);
  // Several live events in a row (four people adding dishes) become one reload, not one each
  const tableTimer = useRef(null);
  const scheduleTableLoad = useCallback(() => {
    if (tableTimer.current) return;
    tableTimer.current = setTimeout(() => {
      tableTimer.current = null;
      loadTableState();
    }, 400);
  }, [loadTableState]);

  // Each table:update carries the table's shared state. This phone keeps its own private "me" details.
  const applySnapshot = useCallback((snap) => {
    setTable((prev) => {
      const mine = prev?.me ? snap.players.find((p) => p.id === prev.me.id) : null;
      return { ...snap, me: mine ? { ...prev.me, ...mine } : null, suggestedName: prev?.suggestedName ?? null };
    });
  }, []);

  // Snapshot of the menu, this table's orders and the lobby: on load, on every reconnect, and every 30 s
  const refresh = useCallback(async () => {
    try {
      const [menu, list, tableState] = await Promise.all([
        api(`/t/${qrToken}`),
        api(`/t/${qrToken}/orders`),
        api(`/t/${qrToken}/table`),
      ]);
      setData(menu);
      setTable(tableState);
      setLoadFailed(false);
      setOrders((prev) => {
        const next = new Map();
        for (const o of list) {
          const old = prev.get(o.id);
          next.set(o.id, isNewer(old, o) ? o : old);
        }
        return next;
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setFatal('This QR code is not valid. Please ask a member of staff.');
      else setLoadFailed(true);
    }
  }, [qrToken]);

  // Live updates
  useEffect(() => {
    refresh();
    const url = process.env.NEXT_PUBLIC_SOCKET_URL; // only set locally
    const socket = io(url, { auth: { qrToken }, ...(url ? { transports: ['websocket'] } : {}) });
    let retry;

    socket.on('connect', refresh);
    // After a deploy the server ends connections on purpose; Socket.IO only reconnects by itself after network drops
    socket.on('disconnect', (why) => {
      if (why === 'io server disconnect') retry = setTimeout(() => socket.connect(), 1000 + Math.random() * 2000);
    });
    socket.on('order:update', (o) => {
      upsertOrder(o);
      if (o.status === 'cancelled') scheduleTableLoad(); // a cancellation changes the bill; new orders come with table:update
    });
    socket.on('table:update', (t) => (t?.snapshot ? applySnapshot(t.snapshot) : scheduleTableLoad()));
    socket.on('game:started', ({ id }) => {
      if (tableRef.current?.me) setGameId(String(id)); // opens on every joined phone
    });
    socket.on('game:answered', () => setGamePing((n) => n + 1));
    socket.on('menu:availability', ({ id, available }) =>
      setData((d) => d && { ...d, menu: d.menu.map((i) => (i.id === id ? { ...i, available } : i)) })
    );
    socket.on('restaurant:busy', ({ busyMode }) => setData((d) => d && { ...d, restaurant: { ...d.restaurant, busyMode } }));
    socket.on('config:changed', () => setTimeout(refresh, Math.random() * 2000));
    socket.on('session:update', (s) => {
      if (s.status === 'open') {
        setClosedInfo(null);
        return refresh();
      }
      const last = tableRef.current; // the table as it was just before it closed
      if (last?.me && last?.sessionId) {
        api(`/t/${qrToken}/recap/${last.sessionId}`).then(setRecap).catch(() => {});
      }
      setGameId(null);
      const billMinor = s.billMinor ?? 0;
      const optedIn = Boolean(tableRef.current?.me?.whatsapp?.on);
      setClosedInfo({ billMinor, paymentMethod: s.paymentMethod, copy: optedIn && billMinor > 0 && s.reason === 'staff' });
      setData((d) => d && { ...d, sessionOpen: false });
      setTable({ open: false });
      setOrders(new Map());
      setMine([]);
      setPending(null);
      setCartOpen(false);
      setNotice(null);
    });

    const poll = setInterval(refresh, 30_000); // safety net if a live event is ever missed
    return () => {
      clearInterval(poll);
      clearTimeout(retry);
      clearTimeout(tableTimer.current);
      socket.disconnect();
    };
  }, 
  [qrToken, refresh, upsertOrder, loadTableState, scheduleTableLoad, applySnapshot]);

  // Cart prices always come from the latest menu, never from what was saved in the cart
  const cartPriced = useMemo(
    () => (data && table?.cart ? priceCart(table.cart, data.menu) : { lines: [], totalMinor: 0, allOk: true }),
    [data, table]
  );
  const categories = useMemo(() => {
    const groups = new Map();
    for (const item of data?.menu ?? []) {
      const c = item.category || 'Menu';
      if (!groups.has(c)) groups.set(c, []);
      groups.get(c).push(item);
    }
    return [...groups];
  }, [data]);
  const orderList = useMemo(
    () => [...orders.values()].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)),
    [orders]
  );

  if (fatal) {
    return (
      <main className="guest center">
        <p className="eyebrow">SmartDine</p>
        <p>{fatal}</p>
      </main>
    );
  }
  if (!data) {
    return (
      <main className="guest center">
        <p className="muted">{loadFailed ? "Can't reach the restaurant right now." : 'Loading the menu…'}</p>
        {loadFailed && <button className="btn" onClick={refresh}>Try again</button>}
      </main>
    );
  }

  const r = data.restaurant;
  const money = (minor) => formatMoney(minor, r.currency, r.locale);
  const open = Boolean(table?.open);
  const players = table?.players ?? [];
  const me = table?.me ?? null;
  const nameOf = (id) => players.find((p) => p.id === String(id))?.name;
  const cartCount = (table?.cart ?? []).reduce((n, l) => n + l.qty, 0);
  const blocker = !r.isOpen
    ? 'The restaurant is closed right now. You can still browse the menu.'
    : r.busyMode
      ? 'The kitchen is very busy right now. Please order with a member of staff.'
      : !open
        ? "Your table isn't open yet. Ask a member of staff to open it, then you can order here."
        : null;

  async function addToCart(line) {
    try {
      await api(`/t/${qrToken}/cart`, { method: 'POST', body: { ...line, notes: line.notes || undefined } });
      setNotice({ tone: 'ok', text: 'Added to the table cart.' });
    } catch (err) {
      setNotice({ tone: 'error', text: reason(err) });
    }
  }

  function handleAdd(line) {
    setSheetItem(null);
    if (!me) {
      setPendingAdd(line); // join first, then add it
      setJoinOpen(true);
      return;
    }
    addToCart(line);
  }

  async function join(body) {
    try {
      await api(`/t/${qrToken}/join`, { method: 'POST', body });
    } catch (err) {
      throw new Error(reason(err));
    }
    setJoinOpen(false);
    await loadTableState();
    if (pendingAdd) {
      const line = pendingAdd;
      setPendingAdd(null);
      await addToCart(line);
    }
  }

  async function saveMe(body) {
    try {
      await api(`/t/${qrToken}/me`, { method: 'PATCH', body });
    } catch (err) {
      throw new Error(reason(err));
    }
    setMeOpen(false);
  }

  async function rerollName() {
    try {
      await api(`/t/${qrToken}/table-name`, { method: 'POST' });
    } catch (err) {
      setNotice({ tone: 'error', text: reason(err) });
    }
  }

  async function changeQty(line, qty) {
    try {
      await api(`/t/${qrToken}/cart/${line.id}`, { method: 'PATCH', body: { qty } });
    } catch (err) {
      setNotice({ tone: 'error', text: reason(err) });
      loadTableState();
    }
  }

  async function sendCart(expectedTotalMinor = cartPriced.totalMinor, { fresh = false } = {}) {
    if (sending || !table?.cart?.length) return;
    // A send whose result we never got is retried with the same key and lines, so it can't order twice
    const retrying = pending && !fresh;
    const key = retrying ? pending.key : crypto.randomUUID();
    const lineIds = retrying ? pending.lineIds : table.cart.map((l) => l.id);
    setPending({ key, lineIds });
    setSending(true);
    setNotice(null);
    try {
      const order = await api(`/t/${qrToken}/cart/send`, {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: { lineIds, expectedTotalMinor },
      });
      setPending(null);
      setCartOpen(false);
      setPriceChange(null);
      setMine((m) => [...new Set([...m, order.id])]);
      upsertOrder(order);
      setNotice({ tone: 'ok', text: 'The table order is with the kitchen.' });
    } catch (err) {
      const outcomeUnknown = !(err instanceof ApiError) || (err.status >= 500 && err.code !== 'BUSY');
      if (outcomeUnknown) {
        setNotice({ tone: 'error', text: "Couldn't reach the restaurant. The cart is safe. Tap \"Retry sending\"." });
        return; // keep the key
      }
      setPending(null);
      if (err.code === 'PRICE_CHANGED') {
        setPriceChange(err.details.totalMinor);
        refresh();
      } else if (err.code === 'ALREADY_SENT') {
        setCartOpen(false);
        setNotice({ tone: 'ok', text: 'Someone at your table already sent these.' });
        loadTableState();
      } else if (err.code === 'ITEM_UNAVAILABLE') {
        setNotice({ tone: 'error', text: 'Something in the cart just sold out. Please remove it and send again.' });
        refresh();
      } else {
        setNotice({ tone: 'error', text: reason(err) });
      }
    } finally {
      setSending(false);
    }
  }

  async function startGame(type) {
    setStarting(true);
    try {
      const game = await api(`/t/${qrToken}/games`, { method: 'POST', body: { type } });
      setGameId(game.id);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'GAME_RUNNING') {
        if (err.details?.gameId) setGameId(String(err.details.gameId));
        setNotice({ tone: 'ok', text: 'Someone just started a game. Jump in!' });
      } else {
        setNotice({ tone: 'error', text: reason(err) });
      }
    } finally {
      setStarting(false);
    }
  }

  async function markPaid(paid) {
    try {
      await api(`/t/${qrToken}/paid`, { method: 'POST', body: { paid } });
    } catch (err) {
      setNotice({ tone: 'error', text: reason(err) });
    }
  }

  async function callStaff(type) {
    try {
      await api(`/t/${qrToken}/requests`, { method: 'POST', body: { type } });
      setCooldown((c) => ({ ...c, [type]: true }));
      setTimeout(() => setCooldown((c) => ({ ...c, [type]: false })), 60_000);
      const text = { bill: 'Your waiter is bringing the bill.', water: 'Water is on its way.', help: 'A member of staff is coming.' };
      setNotice({ tone: 'ok', text: text[type] });
    } catch (err) {
      setNotice({ tone: 'error', text: reason(err) });
    }
  }

  async function cancel(id) {
    try {
      upsertOrder(await api(`/t/${qrToken}/orders/${id}/cancel`, { method: 'POST' }));
      setNotice({ tone: 'ok', text: 'Order cancelled.' });
    } catch (err) {
      setNotice({ tone: 'error', text: reason(err) });
    }
  }

  return (
    <main className="guest">
      <header className="top">
        <p className="eyebrow">Table {data.table.number}</p>
        <h1>{r.name}</h1>
        {open && (
          <>
            <p className="table-name">
              {table.tableName}
              <button className="icon-btn" aria-label="Give the table a new name" title="New table name" onClick={rerollName}>
                🎲
              </button>
            </p>
            <div className="avatars">
              {players.map((p) => (
                <span key={p.id} className={`avatar ${me?.id === p.id ? 'me' : ''}`}>
                  {p.avatar} {p.name}
                </span>
              ))}
              {me ? (
                <button className="btn small" onClick={() => setMeOpen(true)}>You</button>
              ) : (
                <button className="btn small primary" onClick={() => setJoinOpen(true)}>Join the table</button>
              )}
            </div>
          </>
        )}
      </header>

      {closedInfo && (
        <p className="banner ok" role="status">
          Thank you for dining with us!
          {closedInfo.billMinor > 0 &&
            ` Your bill was ${money(closedInfo.billMinor)}${closedInfo.paymentMethod ? `, paid by ${PAYMENT_LABEL[closedInfo.paymentMethod]}` : ''}.`}
          {closedInfo.copy && ' The restaurant will send a copy to your WhatsApp.'}
        </p>
      )}
      {blocker && !closedInfo && <p className="banner warn">{blocker}</p>}
      {notice && (
        <p className={`banner ${notice.tone}`} role="status" onClick={() => setNotice(null)}>
          {notice.text}
        </p>
      )}

      {open && (
        <div className="actions three">
          <button className="btn" disabled={cooldown.help} onClick={() => callStaff('help')}>
            {cooldown.help ? 'Coming' : 'Call staff'}
          </button>
          <button className="btn" disabled={cooldown.water} onClick={() => callStaff('water')}>
            {cooldown.water ? 'On its way' : 'Water'}
          </button>
          <button className="btn" disabled={cooldown.bill} onClick={() => callStaff('bill')}>
            {cooldown.bill ? 'Requested' : 'Bill'}
          </button>
        </div>
      )}

      {orderList.length > 0 && (
        <section>
          <h2>Your table's orders</h2>
          <ul className="list">
            {orderList.map((o) => (
              <li key={o.id} className="order">
                <div className="order-head">
                  <strong>{money(o.totalMinor)}</strong>
                  <span className={`status ${o.status}`}>{STATUS_LABEL[o.status] ?? o.status}</span>
                </div>
                <ul className="order-lines">
                  {o.items.map((i, n) => (
                    <li key={n}>
                      {i.qty}× {i.name}
                      {describeLine(i) && ` (${describeLine(i)})`}
                      {i.shared ? <span className="owner"> · shared</span> : i.playerId && nameOf(i.playerId) && <span className="owner"> · {nameOf(i.playerId)}</span>}
                    </li>
                  ))}
                </ul>
                {o.status === 'placed' && mine.includes(o.id) && (
                  <button className="link" onClick={() => cancel(o.id)}>Cancel this order</button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {open && (
        <GamesPanel
          games={table.games}
          joined={Boolean(me)}
          busy={starting}
          onStart={startGame}
          onOpen={setGameId}
          onJoin={() => setJoinOpen(true)}
        />
      )}

      {open && <BillPanel bill={table.bill} players={players} meId={me?.id} money={money} onPaid={markPaid} />}
      {me?.whatsapp?.on && (table?.bill?.totalMinor ?? 0) > 0 && (
        <p className="hint">You'll get a copy of the bill, with your share, on WhatsApp when the table closes.</p>
      )}

      {categories.map(([category, items]) => (
        <section key={category}>
          <h2>{category}</h2>
          <ul className="list">
            {items.map((item) => {
              const from = item.variants.length ? Math.min(...item.variants.map((v) => v.priceMinor)) : item.priceMinor;
              return (
                <li key={item.id}>
                  <button className="item" disabled={!item.available} onClick={() => setSheetItem(item)}>
                    <span className="item-main">
                      {item.photo && <img className="thumb" src={item.photo.small} alt="" loading="lazy" width={72} height={72} />}
                      <span>
                        <span className="item-name">
                          {r.showVegSymbols && <DietMark dietary={item.dietary} />}
                          {item.name}
                        </span>
                        {item.description && <span className="item-desc">{item.description}</span>}
                      </span>
                    </span>
                    <span className="price">
                      {item.available ? `${item.variants.length ? 'from ' : ''}${money(from)}` : <span className="tag">Sold out</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {open && cartCount > 0 && !cartOpen && (
        <button className="cart-bar" onClick={() => setCartOpen(true)}>
          <span>Table cart · {cartCount}</span>
          <span>{money(cartPriced.totalMinor)}</span>
        </button>
      )}

      {cartOpen && open && (
        <TableCartSheet
          priced={cartPriced}
          players={players}
          meId={me?.id}
          money={money}
          blocker={blocker}
          sending={sending}
          retrying={Boolean(pending)}
          onQty={changeQty}
          onSend={() => sendCart()}
          onClose={() => setCartOpen(false)}
        />
      )}

      {sheetItem && (
        <ItemSheet
          item={data.menu.find((i) => i.id === sheetItem.id) ?? sheetItem}
          money={money}
          players={me ? players : undefined}
          onClose={() => setSheetItem(null)}
          onAdd={handleAdd}
        />
      )}

      {joinOpen && open && !me && (
        <JoinSheet
          suggestedName={table.suggestedName}
          avatars={table.avatars}
          onJoin={join}
          onClose={() => {
            setJoinOpen(false);
            setPendingAdd(null);
          }}
        />
      )}

      {meOpen && me && <MeSheet me={me} avatars={table.avatars} onSave={saveMe} onClose={() => setMeOpen(false)} />}

          {gameId && open && (
        <GameSheet
          qrToken={qrToken}
          gameId={gameId}
          meId={me?.id}
          ping={gamePing}
          onClose={() => {
            setGameId(null);
            loadTableState();
          }}
        />
      )}

      {recap && <RecapCard recap={recap} onClose={() => setRecap(null)} />}

      {priceChange !== null && (
        <Sheet
          title="Prices have changed"
          onClose={() => setPriceChange(null)}
          footer={
            <div className="sheet-actions">
              <button className="btn" onClick={() => { setPriceChange(null); setCartOpen(true); }}>Review cart</button>
              <button className="btn primary" disabled={sending} onClick={() => sendCart(priceChange, { fresh: true })}>
                Send for {money(priceChange)}
              </button>
            </div>
          }
        >
          <p>Some prices changed while the table was choosing. The new total is <strong>{money(priceChange)}</strong>.</p>
        </Sheet>
      )}
    </main>
  );
}