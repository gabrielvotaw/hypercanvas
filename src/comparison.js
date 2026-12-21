import { randomInt, createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { newId, oneLine, Refused } from './boards.js';
import { ASSET_NAME } from './images.js';
import { box, findSpot } from '../public/layout.js';

function check(condition, message) {
  if (!condition) throw new Refused(message, 400);
}

function shuffled(list) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// Copy just the content. A later edit or file swap must not change a ballot.
function option(board, spec, index) {
  if (typeof spec === 'string') spec = { text: spec };
  check(spec && typeof spec === 'object', 'Expected an option with text, asset, URL or source.');
  const item = spec.source ? board.items.get(spec.source) : spec;
  check(item && (!spec.source || ['note', 'heading', 'image', 'audio', 'link'].includes(item.type)), 'Choose existing notes, headings, media or links.');
  const { text, asset, url } = item;
  if (asset) check(typeof asset === 'string' && ASSET_NAME.test(asset) && existsSync(board.assetPath(asset)), 'Upload the asset to this board first.');
  if (url) check(!asset && typeof url === 'string' && /^https?:\/\//i.test(url) && URL.canParse(url), 'Use an HTTP or HTTPS link.');
  check((text == null || typeof text === 'string') && (asset || url || text?.trim()), 'Every option needs content.');
  return { label: oneLine(spec.label, 80) || '#' + (index + 1), text, asset, url,
    source: spec.source || undefined, by: spec.source ? item.by : undefined };
}

function build(board, { ids, rounds, blind = true, shuffle = true, passes = 1, pairwise = false }) {
  check(typeof blind === 'boolean' && typeof shuffle === 'boolean', 'Use true or false for blind and shuffle.');
  if (ids) {
    check(Array.isArray(ids) && ids.length >= 2 && ids.length <= 12 && new Set(ids).size === ids.length &&
      [1, 2, 3].includes(passes), 'Choose 2 to 12 different items and 1 to 3 passes.');
    const options = ids.map((source, i) => ({ source, label: '#' + (i + 1) }));
    const batch = pairwise ? options.flatMap((a, i) => options.slice(i + 1).map(b => ({ options: [a, b] }))) : [{ options }];
    rounds = Array.from({ length: passes }, () => shuffle ? shuffled(batch) : batch).flat();
  }
  check(Array.isArray(rounds) && rounds.length && rounds.length <= 200, 'Provide 1 to 200 rounds.');
  let bytes = 0;
  const entries = rounds.map(r => {
    check(Array.isArray(r?.options) && r.options.length >= 2 && r.options.length <= 12, 'Each round needs 2 to 12 options.');
    const choices = r.options.map((s, i) => option(board, s, i));
    check(new Set(choices.map(o => o.label)).size === choices.length, 'Use distinct labels within a round.');
    const entry = { prompt: oneLine(r.prompt, 500), options: shuffle ? shuffled(choices) : choices };
    bytes += Buffer.byteLength(JSON.stringify(entry));
    check(bytes <= 5_000_000, 'Comparison content exceeds 5 MB. Use uploaded assets for media.');
    return entry;
  });
  return { id: newId(), blind, entries, round: 0, votes: {} };
}

function widget(board, c, text, by, agent, anchor) {
  const now = Date.now();
  const item = { id: c.id, type: 'comparison', text: oneLine(text, 100) || 'Comparison', by: oneLine(by, 60),
    agent, w: c.entries[0].options.length > 2 ? 780 : 560, h: 560, createdAt: now, z: now };
  const parent = board.items.get(anchor?.in);
  return Object.assign(item, findSpot(board.all(), box(item), parent || anchor));
}

export async function createComparison(board, spec, agent) {
  const c = build(board, spec);
  const anchor = board.items.get(spec.near || spec.ids?.[0]);
  const item = widget(board, c, spec.title, agent || spec.by, !!agent, anchor);
  board.comparisons.set(c.id, c);
  try {
    await board.apply([{ op: 'put', item }], { agent, what: 'created comparison “' + item.text + '”', feedback: false });
  } catch (err) {
    if (!board.items.has(c.id)) board.comparisons.delete(c.id);
    throw err;
  }
  return { id: c.id, rounds: c.entries.length };
}

const voterKey = (c, token) => createHash('sha256').update(c.id + token).digest('hex');

function lookup(board, id) {
  const c = board.comparisons.get(id);
  if (!c || board.items.get(id)?.type !== 'comparison') throw new Refused('Comparison no longer on this board.', 404);
  return c;
}

function results(c) {
  const totals = new Map();
  const rounds = c.entries.map(({ prompt, options, ballots }) => {
    const rows = options.map(option => ({ ...option, points: 0, wins: 0, ties: 0, rejected: 0, losses: 0 }));
    for (const { picks } of ballots) rows.forEach((row, i) => {
      if (!picks.length) row.rejected++;
      else if (!picks.includes(i)) row.losses++;
      else {
        row[picks.length === 1 ? 'wins' : 'ties']++;
        row.points += 1 / picks.length / ballots.length;
      }
    });
    for (const row of rows) {
      const total = totals.get(row.label) || { label: row.label, points: 0, wins: 0, ties: 0, rejected: 0, losses: 0, appearances: 0 };
      total.appearances++;
      for (const k of ['points', 'wins', 'ties', 'rejected', 'losses']) total[k] += row[k];
      totals.set(row.label, total);
    }
    return { prompt, options: rows, ballots };
  });
  const rows = [...totals.values()];
  for (const row of rows) row.points = +row.points.toFixed(8);
  rows.sort((a, b) => b.points - a.points || a.label.localeCompare(b.label, undefined, { numeric: true }));
  const leaders = rows.filter(r => r.points && r.points === rows[0].points).map(r => r.label);
  const outcome = !leaders.length ? 'All rejected' : (leaders.length === 1 ? 'Winner · ' : 'Tie · ') + leaders.join(', ');
  return { outcome, rows, rounds };
}

export function viewComparison(board, id, token, requested = null) {
  const c = lookup(board, id);
  const { round: current, blind, entries, votes } = c;
  const round = requested === null || !token || current === entries.length ? current : Number(requested);
  check(Number.isInteger(round) && round >= 0 && round <= current, 'That round is not available.');
  const info = { id, title: board.items.get(id).text, round, total: entries.length, blind };
  if (round === entries.length) return { ...info, ...results(c), saved: c.saved };
  const { prompt, options, ballots, voters } = entries[round];
  if (!token) return { ...info, status: 'Voting', count: Object.keys(votes).length };
  const key = voterKey(c, token);
  const mine = round === current ? votes[key] : ballots[voters?.indexOf(key)];
  return { ...info, current, prompt, count: ballots?.length ?? Object.keys(votes).length, mine,
    options: blind ? options.map(({ text, asset, url }) => ({ asset, url, text: asset || url ? undefined : text })) : options };
}

async function saveSummary(board, c, by) {
  if (c.saved && board.items.has(c.saved)) return { saved: c.saved };
  const { outcome, rows } = results(c);
  const anchor = board.items.get(c.id);
  const lines = rows.map(row => {
    const matches = c.entries.flatMap(e => e.options.filter(o => o.label === row.label));
    const first = matches[0];
    const detail = matches.every(o => o.source === first.source && o.text === first.text && o.asset === first.asset && o.url === first.url)
      ? ' · ' + oneLine(first.text || first.url || first.asset, 70) + (first.source ? ' [' + first.source + ']' : '') : '';
    return row.label + detail + '\n' + (+row.points.toFixed(3)) + ' pts · Wins ' + row.wins + ' · Ties ' + row.ties + ' · Rejected ' + row.rejected;
  });
  const text = [anchor.text, outcome, 'Full results · results/' + c.id, ...lines.slice(0, 20)].join('\n\n');
  const item = { id: newId(), type: 'note', text, by: oneLine(by, 60), w: 380, createdAt: Date.now(), z: Date.now() };
  Object.assign(item, findSpot(board.all(), box(item), board.items.get(anchor.in) || anchor));
  c.saved = item.id;
  await board.apply([{ op: 'put', item }], { feedback: false });
  return { saved: item.id };
}

export async function updateComparison(board, input, token) {
  const { action, id, round, picks, feedback = '' } = input;
  if (action === 'start') return createComparison(board, input);
  const c = lookup(board, id);
  const revising = action === 'revise' && Number.isInteger(round) && round >= 0 && round < c.round && c.round < c.entries.length;
  if (round !== c.round && !revising) throw new Refused('The comparison has changed.');
  if (action === 'save' && round === c.entries.length) return saveSummary(board, c, input.by);
  const entry = c.entries[round];
  check(entry && /^[a-f0-9]{32}$/.test(token), 'Voting is closed.');
  const key = voterKey(c, token);
  if (action === 'vote' || revising) {
    check(Array.isArray(picks) && picks.length <= entry.options.length && picks.every(i => Number.isInteger(i) && i >= 0 && i < entry.options.length)
      && new Set(picks).size === picks.length, 'Choose valid options.');
    check(typeof feedback === 'string' && feedback.length <= 1000, 'Feedback can contain up to 1000 characters.');
    const ballot = { picks, feedback: feedback.trim() };
    if (revising) {
      const index = entry.voters?.indexOf(key);
      check(index >= 0, 'Only your own submitted votes can be edited.');
      entry.ballots[index] = ballot;
    } else c.votes[key] = ballot;
  } else if (action === 'next' && c.votes[key]) {
    // Keep ownership separate from the anonymous ballots returned by results().
    entry.voters = Object.keys(c.votes);
    entry.ballots = Object.values(c.votes);
    c.round++;
    c.votes = {};
  } else throw new Refused('Vote before advancing.', 400);
  await board.save();
  board.tell('comparison', id);
  return { id };
}
