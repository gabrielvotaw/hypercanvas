// Finds a free spot for what agents add, since they can't drag it into place.

const GAP = 40;

/** Rough size of an item. The browser measures notes for real; this is an estimate. */
export function box(item) {
  let w = item.w ?? 240, h = item.h ?? 120;
  if (item.type === 'note') {
    const [letter, row] = item.agent ? [7.4, 21] : [8.3, 22]; // handwriting is wider
    const perLine = Math.max(8, Math.floor((w - 28) / letter));
    const lines = String(item.text ?? '').split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0);
    h = Math.max(84, lines * row + 50);
  } else if (item.type === 'heading') {
    const size = item.size ?? 40;
    w = Math.max(60, String(item.text ?? '').length * size * 0.56);
    h = size * 1.2;
  } else if (item.type === 'link') h = 84;
  else if (item.type === 'audio') h = 92;
  else if (item.type === 'image' && item.text) h += 30 + 18 * Math.floor(item.text.length / (w / 7));
  return { x: item.x ?? 0, y: item.y ?? 0, w, h };
}

const hits = (a, b) => a.x < b.x + b.w + GAP && b.x < a.x + a.w + GAP && a.y < b.y + b.h + GAP && b.y < a.y + a.h + GAP;
/** Does the line between the middles of `a` and `b` pass through `other`? */
function crosses(a, b, other) {
  const x = a.x + a.w / 2, y = a.y + a.h / 2, dx = b.x + b.w / 2 - x, dy = b.y + b.h / 2 - y;
  let from = 0, to = 1;
  for (const [p, d, lo, hi] of [[x, dx, other.x, other.x + other.w], [y, dy, other.y, other.y + other.h]]) {
    if (Math.abs(d) < 1e-6) { if (p < lo || p > hi) return false; continue; }
    const s = (lo - p) / d, t = (hi - p) / d;
    from = Math.max(from, Math.min(s, t)); to = Math.min(to, Math.max(s, t));
  }
  return from < to;
}
export const placed = (items) => items.filter((i) => i.type !== 'arrow' && i.type !== 'pin');

export function findSpot(items, size, anchor) {
  // Next to something in a section is inside that section, so it is no obstacle there.
  const taken = placed(items).filter((i) => i.type !== 'draw' && i.id !== anchor?.in).map(box);
  if (!taken.length) return { x: 0, y: 0 };
  if (!anchor) {
    return { x: Math.min(...taken.map((b) => b.x)), y: Math.max(...taken.map((b) => b.y + b.h)) + GAP * 2 };
  }
  const a = box(anchor);
  const options = [];
  for (let dy = 0; dy <= 60; dy++) for (let dx = 0; dx <= 24; dx++) {
    // Prefer directly below, then to the right, then further out.
    options.push({ x: a.x + dx * 60, y: a.y + a.h + GAP + dy * 40, cost: dx * 70 + dy * 40 });
    options.push({ x: a.x + a.w + GAP + dx * 60, y: a.y + dy * 40, cost: 60 + dx * 70 + dy * 40 });
  }
  // An arrow that runs behind something else is hard to follow, so a clear path
  // is worth going further out for.
  const others = taken.filter((b) => b.x !== a.x || b.y !== a.y);
  let free = null;
  for (const p of options.sort((one, two) => one.cost - two.cost)) {
    if (free && p.cost >= free.cost) break;
    const spot = { x: p.x, y: p.y, w: size.w, h: size.h };
    if (taken.some((b) => hits(spot, b))) continue;
    const cost = p.cost + (others.some((b) => crosses(a, spot, b)) ? 700 : 0);
    if (!free || cost < free.cost) free = { ...p, cost };
  }
  return free ? { x: free.x, y: free.y } : findSpot(items, size);
}

export function nearest(items, target, count) {
  const t = box(target);
  const gap = (i) => {
    const b = box(i);
    return Math.hypot(Math.max(0, b.x - t.x - t.w, t.x - b.x - b.w), Math.max(0, b.y - t.y - t.h, t.y - b.y - b.h));
  };
  return placed(items).filter((i) => i.id !== target.id && i.type !== 'draw' && i.type !== 'section')
    .map((i) => [gap(i), i]).sort((a, b) => a[0] - b[0]).slice(0, count).map(([, i]) => i);
}
