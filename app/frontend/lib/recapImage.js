const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"';
const GOLD = '#c9a24a';
const TEXT = '#f5f1e8';
const MUTED = '#a39d90';

// Draws the recap as a 1080×1350 PNG (Instagram portrait size) in the SmartDine dark-and-gold style
export function recapImage(recap) {
  const W = 1080;
  const H = 1350;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#17120a');
  bg.addColorStop(1, '#050505');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = GOLD;
  ctx.lineWidth = 3;
  ctx.strokeRect(48, 48, W - 96, H - 96);
  ctx.textAlign = 'center';

  let y = 170;
  const write = (text, { size, color = TEXT, weight = 600, gap = size * 1.6 }) => {
    if (y > H - 170) return; // keeps the footer clear
    ctx.font = `${weight} ${size}px ${FONT}`;
    ctx.fillStyle = color;
    let t = String(text);
    while (ctx.measureText(t).width > W - 200 && t.length > 4) t = `${t.slice(0, -2)}…`;
    ctx.fillText(t, W / 2, y);
    y += gap;
  };
  const divider = () => {
    ctx.strokeStyle = 'rgba(201, 162, 74, 0.4)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(W / 2 - 120, y - 30);
    ctx.lineTo(W / 2 + 120, y - 30);
    ctx.stroke();
    y += 30;
  };

  const date = new Date(recap.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
  write(recap.restaurantName.toUpperCase(), { size: 30, color: GOLD, weight: 700, gap: 90 });
  write(recap.tableName, { size: 64, weight: 800, gap: 60 });
  write(date, { size: 28, color: MUTED, gap: 100 });
  write(recap.players.map((p) => p.avatar).join('  '), { size: 64, gap: 55 });
  write(recap.players.map((p) => p.name).join(' · '), { size: 28, color: MUTED, gap: 100 });
  divider();

  write(`🍽️ ${recap.dishes} dishes`, { size: 36, gap: 55 });
  if (recap.topDish) write(`Most ordered: ${recap.topDish.name}`, { size: 30, color: MUTED, gap: 90 });

  if (recap.mvp) {
    write('TABLE MVP', { size: 24, color: GOLD, weight: 700, gap: 50 });
    write(`🏆 ${recap.mvp.avatar} ${recap.mvp.name} · ${recap.mvp.points} pts`, { size: 40, weight: 700, gap: 80 });
  }
  for (const g of recap.games.slice(0, 4)) {
    write(`${g.emoji} ${g.title}: ${g.winner.avatar} ${g.winner.name}`, { size: 30, gap: 50 });
  }
  if (recap.titles.length) y += 20;
  for (const t of recap.titles) write(`${t.title}: ${t.avatar} ${t.name}`, { size: 28, color: MUTED, gap: 46 });

  ctx.font = `700 26px ${FONT}`;
  ctx.fillStyle = GOLD;
  ctx.fillText('ORDERED WITH SMARTDINE', W / 2, H - 100);

  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not create the image'))), 'image/png')
  );
}