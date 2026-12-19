// Shapes as SVG paths. A box is { x, y, w, h }, in board coordinates.

export const round = (n) => Math.round(n * 10) / 10;

/** Where a line from the middle of `r` towards (tx, ty) leaves the box. */
function edge(r, tx, ty, pad) {
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2, dx = tx - cx, dy = ty - cy;
  if (!dx && !dy) return [cx, cy];
  const s = Math.min((r.w / 2 + pad) / Math.abs(dx || 1e-9), (r.h / 2 + pad) / Math.abs(dy || 1e-9), 1);
  return [cx + dx * s, cy + dy * s];
}
/** An arrow from box `a` to box `b`: a smooth curve from side to side, or a straight line. */
export function arrowPath(a, b, straight) {
  const PAD = 6, ca = [a.x + a.w / 2, a.y + a.h / 2], cb = [b.x + b.w / 2, b.y + b.h / 2];
  const gapX = Math.max(b.x - a.x - a.w, a.x - b.x - b.w), gapY = Math.max(b.y - a.y - a.h, a.y - b.y - b.h);
  let start, end, bend = '', angle;
  if (straight || Math.max(gapX, gapY) < PAD * 2 + 14) { // no room to curve
    start = edge(a, ...cb, PAD); end = edge(b, ...ca, PAD);
    angle = Math.atan2(end[1] - start[1], end[0] - start[0]);
  } else {
    // Normally leave and arrive through facing sides.
    const down = gapY >= Math.min(gapX, 48); // up and down when there is room, so fans stay tidy
    const axis = down ? 1 : 0, side = down ? 'h' : 'w', dir = Math.sign(cb[axis] - ca[axis]) || 1;
    start = [...ca]; end = [...cb];
    start[axis] += dir * (a[side] / 2 + PAD);
    end[axis] -= dir * (b[side] / 2 + PAD);
    const along = Math.abs(end[axis] - start[axis]), across = Math.abs(end[1 - axis] - start[1 - axis]);
    const pull = Math.max(along * .5, Math.min(across * .3, 70));
    const c1 = [...start], c2 = [...end];
    const verticalRoom = Math.abs(cb[1] - ca[1]) - a.h / 2 - PAD;
    if (!down && verticalRoom >= 24 && across > 1.5 * gapX) {
      // A steep sideways S would squeeze through the gap. Turn once in the open
      // space above or below the source, still entering the target from the side.
      const dy = Math.sign(cb[1] - ca[1]);
      start = [ca[0], ca[1] + dy * (a.h / 2 + PAD)];
      c1[0] = start[0];
      c1[1] = start[1] + dy * verticalRoom * .55;
      c2[0] -= (end[0] - start[0]) * .55;
    } else {
      c1[axis] += dir * pull; c2[axis] -= dir * pull;
    }
    bend = `C${c1.map(round)} ${c2.map(round)} `;
    angle = down ? dir * Math.PI / 2 : (dir > 0 ? 0 : Math.PI);
  }
  const back = (d, o) => [round(end[0] - Math.cos(angle + o) * d), round(end[1] - Math.sin(angle + o) * d)];
  return { shaft: `M${start.map(round)}${bend || 'L'}${back(8, 0)}`, head: `M${end.map(round)}L${back(13, .42)}L${back(13, -.42)}Z` };
}

/** A smooth line through points written as "x,y x,y". */
export function strokePath(points = '') {
  const p = points.split(' ').map((s) => s.split(',').map(Number)).filter((q) => q.length === 2 && q.every(Number.isFinite));
  if (!p.length) return '';
  let d = `M${p[0]}`;
  for (let i = 1; i < p.length - 1; i++) d += `Q${p[i]} ${round((p[i][0] + p[i + 1][0]) / 2)},${round((p[i][1] + p[i + 1][1]) / 2)}`;
  return `${d}L${p.at(-1)}`;
}

/** The ellipse that fits between two corners. */
export function ellipse(a, b) {
  const rx = Math.abs(b.x - a.x) / 2, ry = Math.abs(b.y - a.y) / 2, x = Math.min(a.x, b.x), y = (a.y + b.y) / 2;
  return `M${x} ${y}a${rx} ${ry} 0 1 0 ${rx * 2} 0a${rx} ${ry} 0 1 0 ${-rx * 2} 0`;
}
