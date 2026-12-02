import { maskPhone } from '../lib/phone.js';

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
    '_Order summary, not a tax invoice._', // fix 9
  ].join('\n');
}

// One link per guest at the table who asked for a copy. Built at close time and never stored (fix 8).
export function billShareLinks({ restaurant, session, orders }) {
  if (!session.billMinor) return [];
  const phones = [...new Set(orders.filter((o) => o.notifyConsent && o.guestPhone).map((o) => o.guestPhone))];
  if (!phones.length) return [];
  const text = encodeURIComponent(billText({ restaurant, session, orders }));
  return phones.map((phone) => ({
    to: maskPhone(phone),
    url: `https://wa.me/${phone.replace(/^\+/, '')}?text=${text}`, // WhatsApp's official click-to-chat link
  }));
}