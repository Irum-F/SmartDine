// SmartDine load test, two scenarios:
//   dinner: TABLES tables of 4 guests do a whole visit over live WebSockets: join, shared cart,
//           two people tapping Send at once, two people starting a game at once, 5 rounds of trivia
//   browse: a rising stream of guests opening the menu, to watch autoscaling
// Run from tools/loadtest:  RUN_ID=$(cat ../../.loadtest-run) TABLES=10 k6 run smartdine.js
import http from 'k6/http';
import ws from 'k6/ws';
import exec from 'k6/execution';
import { check, fail, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import { randomIntBetween, uuidv4 } from 'https://jslib.k6.io/k6-utils/1.4.0/index.js';

const BASE = __ENV.BASE_URL || 'https://smartdine.lab.irum.dev';
const WS_BASE = BASE.replace(/^http/, 'ws');
const RUN_ID = __ENV.RUN_ID || '';
const TABLES = Number(__ENV.TABLES || 10);
const SCENARIO = __ENV.SCENARIO || 'dinner';
const RPS = Number(__ENV.RPS || 60);
const SEATS = 4;
const STAGGER_SECONDS = 0.5; // a new table sits down every half second
const VISIT_SECONDS = 125;

if (!/^[0-9a-f]{28}$/.test(RUN_ID)) throw new Error('Set RUN_ID: RUN_ID=$(cat ../../.loadtest-run) k6 run smartdine.js');

const tokenFor = (n) => `${RUN_ID}${String(n).padStart(4, '0')}`;

// 409 is an expected answer in this test (a double tap, a game already running), not a failure
http.setResponseCallback(http.expectedStatuses({ min: 200, max: 299 }, 409));

const ordersSent = new Counter('orders_sent');
const doubleSendsBlocked = new Counter('double_sends_blocked');
const sendFailures = new Counter('send_failures');
const duplicateOrderTables = new Counter('duplicate_order_tables');
const gamesStarted = new Counter('games_started');
const gameStartConflicts = new Counter('game_start_conflicts');
const gameStartFailures = new Counter('game_start_failures');
const answersOk = new Counter('answers_ok');
const answersLate = new Counter('answers_late');
const answerFailures = new Counter('answer_failures');
const wsConnected = new Counter('ws_connected');
const wsErrors = new Counter('ws_errors');
const eventDelay = new Trend('event_delay_ms', true);

const SCENARIOS = {
  dinner: { executor: 'per-vu-iterations', exec: 'dinner', vus: TABLES * SEATS, iterations: 1, maxDuration: '10m' },
  browse: {
    executor: 'ramping-arrival-rate',
    exec: 'browse',
    startRate: 5,
    timeUnit: '1s',
    preAllocatedVUs: 50,
    maxVUs: 400,
    stages: [
      { target: RPS, duration: '2m' },
      { target: RPS, duration: '8m' },
      { target: 0, duration: '1m' },
    ],
  },
};
const THRESHOLDS = {
  dinner: {
    checks: ['rate>0.99'],
    http_req_failed: ['rate<0.01'],
    'http_req_duration{name:send}': ['p(95)<1000'],
    'http_req_duration{name:table}': ['p(95)<800'],
    'http_req_duration{name:answer}': ['p(95)<800'],
    duplicate_order_tables: ['count==0'],
    ws_errors: ['count==0'],
    event_delay_ms: ['p(95)<1000'],
  },
  browse: {
    checks: ['rate>0.99'],
    http_req_failed: ['rate<0.01'],
    'http_req_duration{name:menu}': ['p(95)<800'],
    'http_req_duration{name:page}': ['p(95)<800'],
  },
};
if (!SCENARIOS[SCENARIO]) throw new Error('SCENARIO must be dinner or browse');

export const options = {
  scenarios: { [SCENARIO]: SCENARIOS[SCENARIO] },
  thresholds: THRESHOLDS[SCENARIO],
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

function json(r) {
  try {
    return r.json();
  } catch (e) {
    return null;
  }
}
function codeOf(r) {
  const body = json(r);
  return body && body.code ? body.code : null;
}
function api(method, path, body, name, headers) {
  return http.request(method, `${BASE}/api${path}`, body === undefined ? null : JSON.stringify(body), {
    headers: Object.assign({ 'Content-Type': 'application/json', Origin: BASE }, headers || {}),
    tags: { name },
  });
}

// Fails fast, with a clear reason, before hundreds of guests start
export function setup() {
  const menu = api('GET', `/t/${tokenFor(1)}`, undefined, 'setup');
  if (menu.status !== 200) fail(`Table 1 didn't load (HTTP ${menu.status}). Did "fixtures.zsh setup" finish?`);
  if (!json(menu).restaurant.isOpen) fail('The restaurant is closed by its opening hours. Run the test during opening hours.');
  const last = json(api('GET', `/t/${tokenFor(TABLES)}/table`, undefined, 'setup'));
  if (!last || !last.open) fail(`Table ${TABLES} isn't open. Run "fixtures.zsh setup ${TABLES}" first.`);
}

export function dinner() {
  const vu = exec.vu.idInTest - 1;
  const tableNo = Math.floor(vu / SEATS) + 1;
  const seat = vu % SEATS;
  const token = tokenFor(tableNo);
  sleep((tableNo - 1) * STAGGER_SECONDS);

  const menuRes = api('GET', `/t/${token}`, undefined, 'menu');
  if (!check(menuRes, { 'menu loaded': (r) => r.status === 200 })) return;
  // Dishes that need no choices (no sizes, no option groups), so "add to cart" never needs a pick
  const needsChoice = (i) => ['variants', 'modifiers', 'modifierGroups', 'options'].some((k) => Array.isArray(i[k]) && i[k].length > 0);
  const dishes = json(menuRes).menu.filter((i) => i.available && !needsChoice(i));
  if (!dishes.length) {
    console.error('Every dish on this menu needs a choice, so the test cannot add any');
    return;
  }
  const priceOf = {};
  dishes.forEach((d) => { priceOf[d.id] = d.priceMinor; });
  const firstLook = json(api('GET', `/t/${token}/table`, undefined, 'table')); // also gives this phone its device cookie
  if (!firstLook || !firstLook.open) return;

  const startedAt = Date.now();
  const at = (seconds) => Math.max(0, startedAt + seconds * 1000 - Date.now());
  const refreshTable = () => api('GET', `/t/${token}/table`, undefined, 'table');
  let gameId = null;
  let lastGameFetch = 0;
  let tableStale = false; // live events mark the table stale; it reloads at most twice a second, like the guest app
  // Logs an error and keeps this phone going, instead of the error silently ending its whole visit
  let latest = firstLook; // the table's state as this phone last saw it
  const safe = (label, fn) => (...args) => {
    try {
      fn(...args);
    } catch (e) {
      console.error(`table ${tableNo} seat ${seat + 1} ${label}: ${e}`);
    }
  };

  function join() {
    const r = api('POST', `/t/${token}/join`, { name: `Guest ${seat + 1}`, avatar: firstLook.avatars[seat] }, 'join');
    check(r, { 'joined the table': (x) => x.status === 200 });
  }

  function addDishes() {
    for (let n = 0; n < randomIntBetween(1, 2); n++) {
      const d = dishes[randomIntBetween(0, dishes.length - 1)];
      const r = api('POST', `/t/${token}/cart`, { menuItemId: d.id, qty: 1 }, 'cart');
      if (!check(r, { 'added to the cart': (x) => x.status === 201 })) {
        console.warn(`table ${tableNo}: add to cart got HTTP ${r.status} ${codeOf(r)}`);
      }
    }
  }

  // Seats 1 and 2 both tap Send at the same moment
  function sendCart() {
    const state = latest; // what this phone's screen shows, like the real Send button
    if (!state || !state.cart || !state.cart.length) return; // the other phone already sent it
    const lineIds = state.cart.map((l) => l.id);
    let expected = 0;
    state.cart.forEach((l) => { expected += (priceOf[l.menuItemId] || 0) * l.qty; });
    const key = uuidv4();
    let r = api('POST', `/t/${token}/cart/send`, { lineIds, expectedTotalMinor: expected }, 'send', { 'Idempotency-Key': key });
    if (r.status === 409 && codeOf(r) === 'PRICE_CHANGED' && json(r).details) {
    r = api('POST', `/t/${token}/cart/send`, { lineIds, expectedTotalMinor: json(r).details.totalMinor }, 'send', { 'Idempotency-Key': key });
    }
    if (r.status === 201) ordersSent.add(1);
    else if (codeOf(r) === 'ALREADY_SENT') doubleSendsBlocked.add(1);
    else {
      sendFailures.add(1);
      console.warn(`table ${tableNo}: send got HTTP ${r.status} ${codeOf(r)}`);
    }
  }

  // Seats 1 and 3 both tap Start at the same moment
  function startGame() {
    const r = api('POST', `/t/${token}/games`, { type: 'trivia' }, 'start-game');
    if (r.status === 201) gamesStarted.add(1);
    else if (codeOf(r) === 'GAME_RUNNING') gameStartConflicts.add(1);
    else {
      gameStartFailures.add(1);
      console.warn(`table ${tableNo}: start game got HTTP ${r.status} ${codeOf(r)}`);
    }
  }

  function answerRound(id, round) {
    const v = json(api('GET', `/t/${token}/games/${id}`, undefined, 'game'));
    if (!v || !v.round || v.round.index !== round || v.phase !== 'answer') {
      answersLate.add(1);
      return;
    }
    const options = v.round.options;
    const r = api('POST', `/t/${token}/games/${id}/answer`, { round, choice: options[randomIntBetween(0, options.length - 1)].id }, 'answer');
    if (r.status === 200) answersOk.add(1);
    else if (codeOf(r) === 'TOO_LATE') answersLate.add(1);
    else answerFailures.add(1);
  }

  function playGame(socket, id) {
    if (gameId === id) return;
    gameId = id;
    const view = json(api('GET', `/t/${token}/games/${id}`, undefined, 'game'));
    if (!view || !view.timing) return;
    const offset = view.serverNow - Date.now();
    for (let i = 0; i < view.timing.rounds; i++) {
      const answerAt = view.timing.startsAt + i * view.timing.roundMs + randomIntBetween(1000, 9000); // people think, then tap
      socket.setTimeout(safe('answer', () => answerRound(id, i)), Math.max(0, answerAt - (Date.now() + offset)));
    }
    const endsAt = view.timing.startsAt + view.timing.rounds * view.timing.roundMs;
    socket.setTimeout(safe('final-scores', () => api('GET', `/t/${token}/games/${id}`, undefined, 'game')), Math.max(0, endsAt + 1500 - (Date.now() + offset)));
}

  // Does what the real guest app does for each live event
  function onEvent(socket, event, data) {
    if (event === 'order:update') {
      if (data && data.updatedAt) eventDelay.add(Date.now() - Date.parse(data.updatedAt));
      if (data && data.status === 'cancelled') tableStale = true;
    } else if (event === 'table:update') {
      if (data && data.snapshot) latest = data.snapshot;
      else tableStale = true;
    } else if (event === 'game:started') {
      playGame(socket, String(data.gameId));
    } else if (event === 'game:answered' && gameId && Date.now() - lastGameFetch > 1000) {
      lastGameFetch = Date.now();
      api('GET', `/t/${token}/games/${gameId}`, undefined, 'game');
    }
  }

  function checkOrders() {
    const orders = json(api('GET', `/t/${token}/orders`, undefined, 'orders'));
    if (!orders) return;
    if (orders.length > 1) duplicateOrderTables.add(1);
    check(orders, { 'the table has exactly one order': (o) => o.length === 1 });
  }

  // Socket.IO over a raw WebSocket: "0" open → "40{auth}" connect → "2"/"3" ping/pong → "42[event,data]" events
  const res = ws.connect(`${WS_BASE}/socket.io/?EIO=4&transport=websocket`, { headers: { Origin: BASE }, tags: { name: 'socket' } }, (socket) => {
    socket.on('message', safe('message', (msg) => {
      if (msg[0] === '0') return socket.send('40' + JSON.stringify({ qrToken: token }));
      if (msg === '2') return socket.send('3');
      if (msg.indexOf('40') === 0) return wsConnected.add(1);
      if (msg.indexOf('44') === 0) {
        wsErrors.add(1);
        console.warn(`table ${tableNo}: socket refused: ${msg}`);
        return socket.close();
      }
      if (msg.indexOf('42') === 0) {
        const packet = JSON.parse(msg.slice(2));
        onEvent(socket, packet[0], packet[1]);
      }
    }));
    socket.on('error', (e) => {
      wsErrors.add(1);
      console.warn(`table ${tableNo}: socket error: ${e.error()}`);
    });

    socket.setInterval(safe('refresh', () => {
      if (!tableStale) return;
      tableStale = false;
      latest = json(refreshTable()) || latest;
    }), 500);
    socket.setTimeout(safe('join', join), at(randomIntBetween(1, 3)));
    socket.setTimeout(safe('add', addDishes), at(randomIntBetween(4, 8)));
    if (seat < 2) socket.setTimeout(safe('send', sendCart), at(25));
    if (seat === 0 || seat === 2) socket.setTimeout(safe('start-game', startGame), at(31));
    socket.setTimeout(safe('finish', () => {
      if (seat === 0) checkOrders();
      socket.close();
    }), at(VISIT_SECONDS));
  });
  check(res, { 'socket connected': (r) => r && r.status === 101 });
}

export function browse() {
  const token = tokenFor(randomIntBetween(1, TABLES));
  check(http.get(`${BASE}/t/${token}`, { tags: { name: 'page' } }), { 'page loaded': (r) => r.status === 200 });
  check(api('GET', `/t/${token}`, undefined, 'menu'), { 'menu loaded': (r) => r.status === 200 });
}