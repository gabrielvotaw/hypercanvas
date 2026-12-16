// Finding things on a board by their words. Used by the page and by the agent's find.

/** Lower case, with accents taken off, so "Café" is found by "cafe". */
export const fold = (text) => (text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The words a thing shows: its text, a section's title, a caption, a comment, a link. */
export const wordsOf = (item) => [item.text, item.type === 'link' && item.url].filter(Boolean).join(' ');

/**
 * What matches `query` on the board, in the order it reads: top to bottom, left to right, with
 * what a section holds right after the section. Every word must be found, in any order. What
 * matches by its words comes first, then what matches only with the name of who wrote it.
 */
export function find(items, query) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const all = [...items], byId = new Map(all.map((i) => [i.id, i]));
  const band = (i) => Math.round((i.y ?? 0) / 160);
  const reads = (a, b) => band(a) - band(b) || (a.x ?? 0) - (b.x ?? 0);
  // What a thing is grouped under: a section it is in, or what a comment pin is on (and its section).
  const top = (i) => {
    for (let n = 0; n < 4; n++) { const up = byId.get(i.on) ?? byId.get(i.in); if (!up || up === i) break; i = up; }
    return i;
  };
  const place = new Map(all.filter((i) => top(i) === i).sort(reads).map((i, n) => [i.id, n]));
  const found = [];
  for (const item of all) {
    if (item.type === 'arrow' || item.type === 'draw') continue;
    const own = fold(wordsOf(item)), by = fold(item.by);
    if (!words.every((w) => own.includes(w) || by.includes(w))) continue;
    found.push({ item, byName: !words.every((w) => own.includes(w)), top: top(item) });
  }
  return found.sort((a, b) => a.byName - b.byName
    || place.get(a.top.id) - place.get(b.top.id)
    || (a.item === a.top ? -1 : 0) - (b.item === b.top ? -1 : 0)
    || reads(a.item, b.item)).map((f) => f.item);
}
