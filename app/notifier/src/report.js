import { AuditLog, Order, TableSession } from './models.js';
import { zonedParts } from './time.js';

const METHOD_LABEL = { upi: 'UPI', cash: 'Cash', card: 'Card', other: 'Other', unrecorded: 'Not recorded' };

export async function buildReport({ restaurant, start, end }) {
  const rid = restaurant._id;
  const window = { $gte: start, $lt: end };
  const [sessions, orders, soldOutLogs] = await Promise.all([
    TableSession.find({ restaurantId: rid, status: 'closed', closedAt: window }).lean(),
    Order.find({ restaurantId: rid, createdAt: window }).lean(),
    AuditLog.find({ restaurantId: rid, action: 'menu.availability', createdAt: window, summary: /^Marked sold out/ }).lean(),
  ]);

  const paid = sessions.filter((s) => (s.billMinor ?? 0) > 0);
  const revenueMinor = paid.reduce((sum, s) => sum + s.billMinor, 0);
  const byMethod = { upi: 0, cash: 0, card: 0, other: 0, unrecorded: 0 };
  for (const s of paid) byMethod[s.paymentMethod ?? 'unrecorded'] += s.billMinor;

  const itemCounts = new Map();
  for (const o of orders.filter((x) => x.status === 'served')) {
    for (const i of o.items ?? []) itemCounts.set(i.name, (itemCounts.get(i.name) ?? 0) + i.qty);
  }
  const topItems = [...itemCounts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([name, qty]) => ({ name, qty }));

  const perHour = new Array(24).fill(0);
  for (const o of orders) perHour[zonedParts(new Date(o.createdAt), restaurant.timezone).hour] += 1;
  const busiestHour = orders.length ? perHour.indexOf(Math.max(...perHour)) : null;

  // Summaries look like: Marked sold out: "Paneer Tikka"
  const soldOut = [...new Set(soldOutLogs.map((a) => a.summary.replace(/^Marked sold out: "?/, '').replace(/"$/, '')))];

  return {
    tablesServed: paid.length,
    revenueMinor,
    averageBillMinor: paid.length ? Math.round(revenueMinor / paid.length) : 0,
    byMethod,
    orders: orders.length,
    cancelled: orders.filter((o) => o.status === 'cancelled').length,
    staffOrders: orders.filter((o) => o.placedBy === 'staff').length,
    topItems,
    busiestHour,
    soldOut,
    empty: sessions.length === 0 && orders.length === 0, // fix 12
  };
}

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const hourRange = (h) => {
  const fmt = (x) => `${x % 12 === 0 ? 12 : x % 12}${x < 12 ? ' am' : ' pm'}`;
  return `${fmt(h)} – ${fmt((h + 1) % 24)}`;
};

export function renderEmail(report, restaurant, { businessDate, appUrl, test = false }) {
  const money = (minor) =>
    new Intl.NumberFormat(restaurant.locale ?? 'en-IN', {
      style: 'currency',
      currency: restaurant.currency ?? 'INR',
      minimumFractionDigits: minor % 100 ? 2 : 0,
      maximumFractionDigits: 2,
    }).format(minor / 100);
  const day = new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(
    new Date(`${businessDate}T00:00:00Z`)
  );

  const rows = [
    ['Revenue', money(report.revenueMinor)],
    ['Tables served', String(report.tablesServed)],
    ['Average bill', money(report.averageBillMinor)],
    ...Object.entries(report.byMethod)
      .filter(([, v]) => v > 0)
      .map(([k, v]) => [`Paid by ${METHOD_LABEL[k]}`, money(v)]),
    ['Orders', `${report.orders} (${report.staffOrders} taken by staff)`],
    ['Cancelled orders', String(report.cancelled)],
    ['Busiest hour', report.busiestHour === null ? '—' : hourRange(report.busiestHour)],
  ];
  const top = report.topItems.map((i) => `${i.qty}× ${i.name}`);
  const subject = `${test ? '[Test] ' : ''}${restaurant.name}: ${money(report.revenueMinor)} from ${report.tablesServed} table${report.tablesServed === 1 ? '' : 's'} on ${day}`;

  const text = [
    `${restaurant.name}, ${day}${test ? ' (so far)' : ''}`,
    '',
    ...rows.map(([k, v]) => `${k}: ${v}`),
    '',
    `Top items: ${top.length ? top.join(', ') : 'none'}`,
    `Sold out during the day: ${report.soldOut.length ? report.soldOut.join(', ') : 'nothing'}`,
    '',
    `Manage the restaurant: ${appUrl}/staff/admin/menu`,
    'You receive this because daily reports are switched on in SmartDine → Admin → Settings.',
  ].join('\n');

  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#faf7f2;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1c1914">
<div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e8e1d6;border-radius:14px;padding:24px">
<p style="margin:0;color:#a77b25;font-size:13px;font-weight:700;letter-spacing:.08em;text-transform:uppercase">Daily report${test ? ' · test' : ''}</p>
<h1 style="margin:4px 0 16px;font-size:22px">${escapeHtml(restaurant.name)}, ${escapeHtml(day)}</h1>
<table style="width:100%;border-collapse:collapse;font-size:15px">
${rows.map(([k, v]) => `<tr><td style="padding:8px 0;border-bottom:1px solid #f0ebe2;color:#6b645a">${escapeHtml(k)}</td><td style="padding:8px 0;border-bottom:1px solid #f0ebe2;text-align:right;font-weight:600">${escapeHtml(v)}</td></tr>`).join('\n')}
</table>
<h2 style="font-size:16px;margin:20px 0 6px">Top items</h2>
<p style="margin:0">${top.length ? top.map(escapeHtml).join('<br>') : 'None'}</p>
<h2 style="font-size:16px;margin:20px 0 6px">Sold out during the day</h2>
<p style="margin:0">${report.soldOut.length ? report.soldOut.map(escapeHtml).join(', ') : 'Nothing'}</p>
<p style="margin:24px 0 0;font-size:13px;color:#6b645a">You receive this because daily reports are switched on in SmartDine → Admin → Settings. <a href="${escapeHtml(appUrl)}/staff/admin/settings" style="color:#a77b25">Change settings</a></p>
</div></body></html>`;

  return { subject, text, html };
}