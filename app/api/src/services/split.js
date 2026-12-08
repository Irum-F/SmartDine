// Splits a table's bill between the people at it, to the exact paisa.
// - byItem: each person pays for what they added; shared dishes are divided between the people sharing them;
//   anything without an owner (staff-mode orders) is divided between everyone.
// - even: the whole bill divided equally.
// Leftover paise go one each to the first people to join, so every split adds up to the bill exactly.
export function splitBill({ orders, players }) {
  const ids = players.map((p) => String(p.id));
  const byItem = new Map(ids.map((id) => [id, 0]));

  const divide = (target, amount, among) => {
    const base = Math.floor(amount / among.length);
    let extra = amount - base * among.length;
    for (const id of among) {
      target.set(id, target.get(id) + base + (extra > 0 ? 1 : 0));
      if (extra > 0) extra -= 1;
    }
  };

  let totalMinor = 0;
  let unassignedMinor = 0;
  for (const o of orders) {
    if (o.status === 'cancelled') continue;
    for (const i of o.items ?? []) {
      const amount = i.unitPriceMinor * i.qty;
      totalMinor += amount;
      const owner = i.playerId != null && byItem.has(String(i.playerId)) ? String(i.playerId) : null;
      if (i.shared) {
        const chosen = (i.sharedWith ?? []).map(String).filter((id) => byItem.has(id));
        const among = chosen.length ? chosen : ids;
        if (among.length) divide(byItem, amount, among);
        else unassignedMinor += amount;
      } else if (owner) {
        byItem.set(owner, byItem.get(owner) + amount);
      } else {
        unassignedMinor += amount;
      }
    }
  }
  if (unassignedMinor && ids.length) divide(byItem, unassignedMinor, ids);

  const even = new Map(ids.map((id) => [id, 0]));
  if (ids.length) divide(even, totalMinor, ids);

  const list = (m) => ids.map((id) => ({ playerId: id, amountMinor: m.get(id) }));
  return { totalMinor, unassignedMinor, byItem: list(byItem), even: list(even) };
}