// Finds a free spot for what agents add, since they can't drag it into place, and for replies.

import { HEAD, PAD } from './sections.js';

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

/**
 * `measure` gives an item's box: the page knows the real sizes, the server estimates them. With
 * `within`, only a spot inside that box will do, and there may be none.
 */
export function findSpot(items, size, anchor, measure = box, within) {
  // Next to something in a section is inside that section, so it is no obstacle there.
  const taken = placed(items).filter((i) => i.type !== 'draw' && i.id !== anchor?.in).map(measure);
  if (!taken.length) return { x: 0, y: 0 };
  if (!anchor) {
    return { x: Math.min(...taken.map((b) => b.x)), y: Math.max(...taken.map((b) => b.y + b.h)) + GAP * 2 };
  }
  const a = measure(anchor);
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
    if (within && !(spot.x >= within.x && spot.y >= within.y && spot.x + spot.w <= within.x + within.w && spot.y + spot.h <= within.y + within.h)) continue;
    if (taken.some((b) => hits(spot, b))) continue;
    const cost = p.cost + (others.some((b) => crosses(a, spot, b)) ? 700 : 0);
    if (!free || cost < free.cost) free = { ...p, cost };
  }
  if (free) return { x: free.x, y: free.y };
  return within ? null : findSpot(items, size, undefined, measure);
}

// A tall image or wide card can have several neighbours along one edge.
// Try the gaps between them while keeping the reply alongside the source.
function slides(start, length, size, boxes, axis, dimension) {
  const end = start + length - size;
  if (end <= start) return [];
  const positions = new Set();
  for (const b of boxes) {
    const after = b[axis] + b[dimension] + PAD;
    const before = b[axis] - PAD - size;
    if (after > start && after <= end) positions.add(after);
    if (before > start && before <= end) positions.add(before);
  }
  positions.add(end);
  return [...positions].sort((a, b) => a - b);
}

/** Keep replies one gap from the source, even when the whole neighbourhood is full. */
export function replySpot(items, size, anchor, measure = box) {
  const a = measure(anchor), { w, h } = size;
  const home = anchor.in && items.find((i) => i.id === anchor.in && i.type === 'section');
  const s = home && measure(home);
  const others = placed(items).filter((i) => i !== anchor && i !== home && i.type !== 'draw').map(measure)
    .filter(b => b.x < a.x + a.w + GAP + w && b.x + b.w > a.x - GAP - w &&
      b.y < a.y + a.h + GAP + h && b.y + b.h > a.y - GAP - h);
  let best, least = Infinity, needsGrowth = false;
  const candidates = [];
  const below = x => ({ x, y: a.y + a.h + GAP });
  const above = x => ({ x, y: a.y - h - GAP });
  const right = y => ({ x: a.x + a.w + GAP, y });
  const left = y => ({ x: a.x - w - GAP, y });
  // A small sideways shift can fit a gap or leave a covered note's edge visible.
  for (const shift of [0, 1, -1]) {
    const x = a.x + shift * Math.min(60, a.w / 2, w / 2);
    const y = a.y + shift * Math.min(40, a.h / 2, h / 2);
    candidates.push(below(x), right(y), left(y), above(x));
  }
  for (const x of slides(a.x, a.w, w, others, 'x', 'w')) candidates.push(below(x), above(x));
  for (const y of slides(a.y, a.h, h, others, 'y', 'h')) candidates.push(right(y), left(y));
  for (const p of candidates) {
    // A draft can grow its section to the right or down. Keep clear of its title.
    if (s && (p.x < s.x + PAD || p.y < s.y + HEAD)) continue;
    const grows = s && (p.x + w + PAD > s.x + s.w || p.y + h + PAD > s.y + s.h);
    let covered = 0;
    for (const b of others) {
      const dx = Math.min(p.x + w, b.x + b.w) - Math.max(p.x, b.x);
      const dy = Math.min(p.y + h, b.y + b.h) - Math.max(p.y, b.y);
      if (dx > 0 && dy > 0) covered += dx * dy;
    }
    // Prefer a clear spot inside the current frame, then a clear spot that grows it.
    if (covered < least || (covered === least && needsGrowth && !grows)) {
      best = p;
      least = covered;
      needsGrowth = grows;
    }
    if (!least && !needsGrowth) return home ? { ...best, in: home.id } : best;
  }
  best ??= { x: a.x, y: a.y + a.h + GAP };
  return home ? { ...best, in: home.id } : best;
}

/** Ordinary additions can use a more distant free spot when the section is crowded. */
export function addSpot(items, size, anchor, measure = box) {
  const home = anchor?.in && items.find((i) => i.id === anchor.in && i.type === 'section');
  if (!home) return findSpot(items, size, anchor, measure);
  const s = measure(home);
  const room = { x: s.x + PAD, y: s.y + HEAD, w: s.w - PAD * 2, h: s.h - HEAD - PAD };
  return { ...(findSpot(items, size, anchor, measure, room) ?? nextIn(items, home, size, measure)), in: home.id };
}

/** The next free spot in a section: after the last row of what it holds, or below it. */
export function nextIn(items, section, size, measure = box) {
  const held = items.filter((i) => i.in === section.id && i.type !== 'pin').map(measure);
  if (!held.length) return { x: section.x + PAD, y: section.y + HEAD };
  const top = Math.max(...held.map((b) => b.y)), row = held.filter((b) => b.y > top - 60);
  const x = Math.max(...row.map((b) => b.x + b.w)) + 24;
  if (x + size.w <= section.x + section.w - PAD) return { x, y: Math.min(...row.map((b) => b.y)) };
  return { x: section.x + PAD, y: Math.max(...held.map((b) => b.y + b.h)) + 24 };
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
