import { maskPhone } from '../lib/phone.js';
import { splitBill } from './split.js';

const PAYMENT_LABEL = { upi: 'UPI', cash: 'cash', card: 'card', other: 'another method' };

export const money = (minor, r) =>
  new Intl.NumberFormat(r.locale ?? 'en-IN', {
    style: 'currency',
    currency: r.currency ?? 'INR',
    minimumFractionDigits: minor % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(minor / 100);

// The message the waiter sends. *bold* and _italic_ are WhatsApp formatting.
export function billText({ restaurant, session, orders }) {
  const lines = new Map(); // the same item across several orders becomes one line
  for (const o of orders.filter((x) => x.status === 'served')) {
    for (const i of o.items) {
      const extras = [i.variantName, ...(i.modifiers ?? []).map((m) => m.option)].filter(Boolean).join(', ');
      const label = extras ? `${i.name} (${extras})` : i.name;
      const line = lines.get(label) ?? { qty: 0, amountMinor: 0 };
      line.qty += i.qty;
      line.amountMinor += i.unitPriceMinor * i.qty;
      lines.set(label, line);
    }
  }
  const paidBy = session.paymentMethod ? `, paid by ${PAYMENT_LABEL[session.paymentMethod]}` : '';
  return [
    `*${restaurant.name}* · Table ${session.tableNumber}`,
    '',
    ...[...lines].map(([label, l]) => `${l.qty}× ${label}: ${money(l.amountMinor, restaurant)}`),
    '',
    `*Total: ${money(session.billMinor, restaurant)}*${paidBy}`,
    '',
    'Thank you for dining with us!',
    '_Order summary, not a tax invoice._',
  ].join('\n');
}

// One link per guest who asked for a copy, built at close time and never stored.
// People who joined the table also get their own share of the bill.
export function billShareLinks({ restaurant, session, orders, players = [] }) {
  if (!session.billMinor) return [];
  const split = splitBill({ orders, players: players.map((p) => ({ id: String(p._id) })) });
  const shareOf = new Map(split.byItem.map((s) => [s.playerId, s.amountMinor]));
  const base = billText({ restaurant, session, orders });

  const recipients = new Map(); // phone → message
  for (const p of players) {
    if (p.notifyConsent && p.phone) {
      recipients.set(p.phone, `${base}\n\nYour share: ${money(shareOf.get(String(p._id)) ?? 0, restaurant)}`);
    }
  }
  for (const o of orders) {
    if (o.notifyConsent && o.guestPhone && !recipients.has(o.guestPhone)) recipients.set(o.guestPhone, base);
  }
  return [...recipients].map(([phone, text]) => ({
    to: maskPhone(phone),
    url: `https://wa.me/${phone.replace(/^\+/, '')}?text=${encodeURIComponent(text)}`,
  }));
}