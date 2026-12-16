// Sections are frames that items belong to. A section moves with what it holds, grows
// around it, and pushes what it grows into out of the way: other sections as a whole.
// When what held an edge out leaves, that edge comes back in.
// Shared by the page and the server. A box is { x, y, w, h }, in board coordinates.
import { round } from './geometry.js';

export const PAD = 24;  // space between the edge of a section and what it holds
export const HEAD = 56; // room for the title at the top
export const GAP = 32;  // space left between a section and what it pushes away

/** Things that can be in a section: not arrows and pins, which belong to what they point at. */
export const canHold = (i) => !!i && !['section', 'arrow', 'pin'].includes(i.type);

/** Is the middle of box `b` inside section `s`? */
export const inside = (b, s) => { const x = b.x + b.w / 2, y = b.y + b.h / 2; return x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h; };
const hits = (a, b, m = 0) => a.x - m < b.x + b.w && b.x < a.x + a.w + m && a.y - m < b.y + b.h && b.y < a.y + a.h + m;
const same = (a, b) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/**
 * The section that a thing at `box` belongs to: the one it is in already, as long as its
 * middle stays inside, or else the smallest one around its middle.
 */
export function sectionFor(sections, box, current) {
  const mine = sections.find((s) => s.id === current);
  if (mine && inside(box, mine)) return mine.id;
  let best;
  for (const s of sections) if (inside(box, s) && (!best || s.w * s.h < best.w * best.h)) best = s;
  return best?.id;
}

/** The smallest size a section can have and still hold everything in it. */
export function smallest(section, held) {
  let w = 160, h = HEAD + 40;
  for (const b of held) { w = Math.max(w, b.x + b.w + PAD - section.x); h = Math.max(h, b.y + b.h + PAD - section.y); }
  return { w: Math.ceil(w), h: Math.ceil(h) };
}

const SLACK = 8; // how near an edge something must be to count as holding it out

/**
 * Pulls in the edges of `section` that were held out by what it held before (`prior`, boxes
 * from before the change, when the section was at `was`) and no longer are (`now`). Edges
 * with room left on purpose, and edges what it still holds reaches, stay where they are.
 * It never gets bigger, and never smaller than 160 wide and HEAD + 40 tall.
 */
export function shrunk(section, was, prior, now) {
  if (!prior.length || !now.length) return section; // an empty section keeps its size
  // Moved without being resized: what it held moved with it, so compare as if it had not.
  const [dx, dy] = was.w === section.w && was.h === section.h ? [section.x - was.x, section.y - was.y] : [0, 0];
  const ends = (list, mx = 0, my = 0) => ({
    l: Math.min(...list.map((b) => b.x + mx)), t: Math.min(...list.map((b) => b.y + my)),
    r: Math.max(...list.map((b) => b.x + b.w + mx)), b: Math.max(...list.map((b) => b.y + b.h + my)),
  });
  const p = ends(prior, dx, dy), c = ends(now), o = { l: was.x + dx, t: was.y + dy, r: was.x + was.w + dx, b: was.y + was.h + dy };
  let l = section.x, t = section.y, r = section.x + section.w, b = section.y + section.h;
  if (o.r - p.r <= PAD + SLACK && c.r < p.r && r - c.r > PAD) r = Math.ceil(c.r + PAD);
  if (o.b - p.b <= PAD + SLACK && c.b < p.b && b - c.b > PAD) b = Math.ceil(c.b + PAD);
  if (p.l - o.l <= PAD + SLACK && c.l > p.l && c.l - l > PAD) l = Math.floor(c.l - PAD);
  if (p.t - o.t <= HEAD + SLACK && c.t > p.t && c.t - t > HEAD) t = Math.floor(c.t - HEAD);
  // Keep the smallest size, counting the far edges as they will be once it grows around what it holds.
  l = Math.max(section.x, Math.min(l, Math.max(r, c.r + PAD) - 160)); t = Math.max(section.y, Math.min(t, Math.max(b, c.b + PAD) - HEAD - 40));
  return { x: l, y: t, w: Math.max(r - l, Math.min(160, section.w)), h: Math.max(b - t, Math.min(HEAD + 40, section.h)) };
}

/**
 * What has to move so that every section holds what is in it.
 * items: everything on the board. boxOf(item): where it is and how big.
 * before: section id -> its box before the change, to tell which way it grew.
 * held: section id -> the boxes of what it held before the change. Those sections shrink
 *   where something that held an edge out has left (see shrunk).
 * only: the sections that may grow, or all of them.
 * still: ids of things someone is writing in or moving. They are not pushed, and nor is a
 *   section that holds one.
 * Returns item id -> the fields to change ({ x, y } and, for sections, { w, h }).
 */
export function settle(items, boxOf, { before = new Map(), held: prior = new Map(), only, still = new Set() } = {}) {
  const all = [...items], out = new Map();
  const sections = all.filter((i) => i.type === 'section');
  if (!sections.length) return out;
  const held = new Map(sections.map((s) => [s.id, []]));
  for (const i of all) if (canHold(i) && held.has(i.in)) held.get(i.in).push(i);

  // Shrink where things left, then grow around what each one holds.
  const blocks = [];
  for (const s of sections) {
    let { x, y, w, h } = prior.has(s.id) ? shrunk(s, before.get(s.id) ?? s, prior.get(s.id), held.get(s.id).map(boxOf)) : s;
    const fitted = { x, y, w, h };
    if (!only || only.has(s.id)) for (const b of held.get(s.id).map(boxOf)) {
      const x0 = Math.min(x, Math.floor(b.x - PAD)), y0 = Math.min(y, Math.floor(b.y - HEAD));
      const x1 = Math.max(x + w, Math.ceil(b.x + b.w + PAD)), y1 = Math.max(y + h, Math.ceil(b.y + b.h + PAD));
      [x, y, w, h] = [x0, y0, x1 - x0, y1 - y0];
    }
    const box = { x, y, w, h };
    if (!same(box, s)) out.set(s.id, { ...box });
    const was = before.get(s.id) ?? s;
    // It pushes if it got bigger, or grew out on a side, even if it shrank on another.
    blocks.push({ id: s.id, box, was, held: held.get(s.id), grew: w > was.w || h > was.h || !same(box, fitted), fixed: still.has(s.id) || held.get(s.id).some((i) => still.has(i.id)) });
  }
  for (const i of all) {
    if (canHold(i) && !held.has(i.in) && i.mark !== 'lock' && !still.has(i.id)) blocks.push({ id: i.id, box: boxOf(i), held: [] });
  }

  // Push what it came too close to, on the sides it grew or moved towards, so a gap is left.
  // What gets pushed pushes in turn. Things that were in the way already are left alone.
  const moved = new Map(), queue = blocks.filter((b) => b.grew);
  for (let steps = 0; queue.length && steps < 2000; steps++) {
    const p = queue.shift(), { x, y, w, h } = p.box, was = p.was;
    for (const b of blocks) {
      if (b === p || b.fixed || !hits(p.box, b.box, GAP)) continue;
      const options = [], o = b.box;
      if (x + w > was.x + was.w && o.x >= was.x + was.w && x + w + GAP > o.x) options.push([x + w + GAP - o.x, 0]);
      if (y + h > was.y + was.h && o.y >= was.y + was.h && y + h + GAP > o.y) options.push([0, y + h + GAP - o.y]);
      if (x < was.x && o.x + o.w <= was.x && o.x + o.w > x - GAP) options.push([x - GAP - o.x - o.w, 0]);
      if (y < was.y && o.y + o.h <= was.y && o.y + o.h > y - GAP) options.push([0, y - GAP - o.y - o.h]);
      if (!options.length) continue;
      const [dx, dy] = options.sort((m, n) => Math.abs(m[0] + m[1]) - Math.abs(n[0] + n[1]))[0];
      b.was = { ...b.box };
      b.box = { ...b.box, x: b.box.x + dx, y: b.box.y + dy };
      const sum = moved.get(b) ?? [0, 0];
      moved.set(b, [sum[0] + dx, sum[1] + dy]);
      queue.push(b);
    }
  }

  // What is in a pushed section goes with it, and so do pins on anything that moved.
  const shift = new Map();
  for (const [b, d] of moved) {
    const item = all.find((i) => i.id === b.id);
    if (item.type === 'section') out.set(b.id, { ...b.box });
    else shift.set(b.id, d);
    for (const i of b.held) shift.set(i.id, d);
  }
  for (const i of all) if (i.type === 'pin' && shift.has(i.on)) shift.set(i.id, shift.get(i.on));
  for (const i of all) {
    const d = shift.get(i.id);
    if (d) out.set(i.id, { x: round(i.x + d[0]), y: round(i.y + d[1]) });
  }
  return out;
}

const SPACE = 24; // between things in a tidied section

/**
 * Tidies `section`: what it holds goes in rows, in the order it reads now (top to bottom,
 * then left to right), as many to a row as fit its width, and the section closes in around
 * them. Pins go with what they are on.
 * Returns item id -> the fields to change, the section's own { w, h } included.
 */
export function tidied(items, section, boxOf) {
  const all = [...items], out = new Map();
  const held = all.filter((i) => canHold(i) && i.in === section.id).map((i) => ({ i, b: boxOf(i) }));
  if (!held.length) return out;

  // Read it into rows: something starting above the middle of the row so far is on it.
  const rows = [];
  for (const it of held.sort((m, n) => m.b.y - n.b.y)) {
    const row = rows.at(-1);
    if (row && it.b.y < row.top + row.h / 2) { row.list.push(it); row.h = Math.max(row.h, it.b.y + it.b.h - row.top); }
    else rows.push({ top: it.b.y, h: it.b.h, list: [it] });
  }
  const order = rows.flatMap((r) => r.list.sort((m, n) => m.b.x - n.b.x));

  // Lay them out again, as wide as the section is now (or the widest thing in it).
  const left = section.x + PAD, width = Math.max(section.w - 2 * PAD, ...order.map(({ b }) => b.w));
  let x = left, y = section.y + HEAD, tall = 0, right = left;
  const shift = new Map();
  for (const { i, b } of order) {
    if (x > left && x + b.w > left + width) { x = left; y += tall + SPACE; tall = 0; }
    shift.set(i.id, [x - b.x, y - b.y]);
    x += b.w + SPACE; tall = Math.max(tall, b.h); right = Math.max(right, x - SPACE);
  }
  for (const i of all) if (i.type === 'pin' && shift.has(i.on)) shift.set(i.id, shift.get(i.on));
  for (const i of all) {
    const d = shift.get(i.id);
    if (d && (d[0] || d[1])) out.set(i.id, { x: round(i.x + d[0]), y: round(i.y + d[1]) });
  }
  const w = Math.max(160, Math.ceil(right + PAD - section.x)), h = Math.max(HEAD + 40, Math.ceil(y + tall + PAD - section.y));
  if (w !== section.w || h !== section.h) out.set(section.id, { w, h });
  return out;
}
