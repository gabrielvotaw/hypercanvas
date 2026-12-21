import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes, randomInt } from 'node:crypto';
import { Notifications } from './wake.js';
import { box } from '../public/layout.js';
import { canHold, settle } from '../public/sections.js';
import { ASSET_NAME, MAX_ASSET_BYTES, SUPPORTED, assetName, dimensions, isSound, sniff } from './images.js';

// The link is the only key to a board, so its id has to be impossible to guess.
const BOARD_ID = /^[A-Za-z0-9]{22}$/;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const newBoardId = () => Array.from({ length: 22 }, () => LETTERS[randomInt(62)]).join('');

const ID = /^[a-z0-9-]{4,40}$/;
const PAGE = /^[A-Za-z0-9_-]{8,40}$/;
const BUSY = ['writing', 'moving'];
const BUSY_FOR = 8000; // pages say they are still busy every 3 seconds
const TYPES = ['note', 'heading', 'image', 'audio', 'link', 'arrow', 'draw', 'pin', 'section', 'comparison'];
const NUMBERS = ['x', 'y', 'w', 'h', 'z', 'size', 'createdAt', 'updatedAt'];
const STRINGS = ['text', 'url', 'asset', 'from', 'to', 'points', 'by', 'on', 'in', 'mark', 're']; // re: what it answers
// open: a question waiting for an agent, or a comment pin that isn't resolved.
// fresh: liked, crossed out or locked in, and no agent has seen that yet.
const FLAGS = ['agent', 'open', 'fresh', 'straight'];
const MARKS = ['like', 'no', 'lock'];
const MAX_ITEMS = 10_000;
const MAX_BOARD_BYTES = 500 * 1024 * 1024;
const KEEP_SNAPSHOTS = 200;
const KEEP_CHANGES = 300;   // agents' changes that can still be undone
const KEEP_SETTLED = 2000;
export const AGENT_BUSY = 120_000; // an agent that made a request this recently is still working  // settled threads

export const newId = () => Date.now().toString(36).slice(-6) + randomBytes(3).toString('hex').slice(0, 4);
export const oneLine = (text, max) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** What to call an item in a sentence: its first words, or what it is. */
export function label(item) {
  const text = oneLine(item?.text, 200);
  if (text) return `"${text.length > 40 ? `${text.slice(0, 40).trim()}…` : text}"`;
  return { image: 'a picture', audio: 'a sound', link: 'a link', arrow: 'an arrow', draw: 'a drawing', pin: 'a comment', section: 'a section' }[item?.type] ?? 'a note';
}

/** Something someone gets back with a reason: an HTTP status other than 400. */
export class Refused extends Error { constructor(message, status = 409) { super(message); this.status = status; } }

/** Keep known fields of the right type. Anyone with the link can send anything. */
export function clean(raw) {
  if (!raw || typeof raw !== 'object' || !ID.test(raw.id) || !TYPES.includes(raw.type)) return null;
  const item = { id: raw.id, type: raw.type };
  for (const k of NUMBERS) if (Number.isFinite(raw[k])) item[k] = Math.round(raw[k] * 100) / 100;
  for (const k of STRINGS) if (typeof raw[k] === 'string') item[k] = raw[k].slice(0, 200_000);
  for (const k of FLAGS) if (raw[k] === true) item[k] = true;
  if (item.by) item.by = oneLine(item.by, 60);
  if (!item.by) delete item.by;
  if (!MARKS.includes(item.mark)) delete item.mark;
  if (item.on && !ID.test(item.on)) delete item.on;
  if (item.re && !ID.test(item.re)) delete item.re;
  if (item.in && (!ID.test(item.in) || ['section', 'arrow', 'pin'].includes(item.type))) delete item.in; // the section it is in
  if (item.type === 'section' && !(item.w > 0 && item.h > 0)) return null;
  if (item.type === 'comparison' && !(item.w >= 320 && item.h >= 240)) return null;
  const media = item.type === 'image' || item.type === 'audio';
  if (media ? !ASSET_NAME.test(item.asset) || isSound(item.asset) !== (item.type === 'audio') : item.asset) return null;
  if (item.type === 'link' ? !/^https?:\/\//i.test(item.url) : item.url) return null;
  if (item.type === 'arrow' ? !(ID.test(item.from) && ID.test(item.to)) : !('x' in item && 'y' in item)) return null;
  return item;
}

/** Windows can refuse to replace a file for a moment while something else reads it. */
async function patiently(fn) {
  for (let n = 1; ; n++) {
    try { return await fn(); } catch (err) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(err.code) || n >= 20) throw err;
      await new Promise((r) => setTimeout(r, 10 * n));
    }
  }
}

/** All boards, each in its own folder: board.json, assets and hourly snapshots. */
export class Boards {
  constructor(dir) {
    this.dir = path.resolve(dir);
    this.loaded = new Map();
  }

  async create(name) {
    const id = newBoardId();
    const board = new Board(id, path.join(this.dir, id), { name: oneLine(name, 80) || 'Untitled board' });
    await fs.mkdir(path.join(board.dir, 'assets'), { recursive: true });
    await board.save();
    this.loaded.set(id, Promise.resolve(board));
    return board;
  }

  /** The board, or null when there is none behind this link. */
  async open(id) {
    if (!BOARD_ID.test(id)) return null;
    if (!this.loaded.has(id)) {
      const loading = this.#load(id);
      this.loaded.set(id, loading);
      loading.then((board) => { if (!board) this.loaded.delete(id); }, () => this.loaded.delete(id));
    }
    return this.loaded.get(id);
  }

  async #load(id) {
    const dir = path.join(this.dir, id);
    const text = await fs.readFile(path.join(dir, 'board.json'), 'utf8').catch((err) => { if (err.code === 'ENOENT') return null; throw err; });
    if (text === null) return null;
    const board = new Board(id, dir, JSON.parse(text));
    for (const file of await fs.readdir(path.join(dir, 'assets')).catch(() => [])) {
      board.bytes += (await fs.stat(path.join(dir, 'assets', file))).size;
    }
    board.notifications.scheduleResume();
    return board;
  }

  async stopNotifications() {
    for (const loading of this.loaded.values()) (await loading)?.notifications.stop();
  }

  /** Wait until everything is on disk. */
  async flush() {
    for (const loading of this.loaded.values()) await (await loading)?.saving;
  }
}

export class Board {
  constructor(id, dir, { name, items = [], settled = [], changes = [], notifications, comparisons = [] }) {
    this.comparisons = new Map(comparisons.map(c => [c.id, c]));
    this.id = id;
    this.dir = dir;
    this.name = name;
    this.items = new Map(items.map(clean).filter(Boolean).map((i) => [i.id, i]));
    // Threads put away from the board, newest first: { id, at, by, title, items }.
    this.settled = settled.map((t) => ({ ...t, items: t.items.map(clean).filter(Boolean) }));
    // What agents changed, oldest first: { id, at, who, what, items: { id: [before, after] }, undone }.
    this.changes = changes;
    this.bytes = 0;
    this.watchers = new Set(); // called with (event, data) on every change
    this.present = new Map();  // page -> { name, doing, ids, until }: who is busy with what, never saved
    this.notifications = new Notifications(this, notifications);
    this.inboxShownAt = 0;     // when an agent last read the inbox
    this.agents = new Map();   // name -> { at, watching }: agents that came, never saved
  }

  all() { return [...this.items.values()]; }

  /**
   * Page `page` is writing in or moving `ids` right now, or nothing when ids is empty.
   * It says so again every few seconds while it is busy; if it stops (the page closed,
   * the connection dropped), it is forgotten after BUSY_FOR.
   */
  busy(page, { name, doing, ids } = {}) {
    if (typeof page !== 'string' || !PAGE.test(page)) throw new Error('that page id is not valid');
    ids = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && ID.test(id)).slice(0, 2000) : [];
    const was = this.present.get(page);
    if (!ids.length || !BUSY.includes(doing)) { if (this.present.delete(page)) this.tellBusy(); return; }
    const now = { name: oneLine(name, 60), doing, ids, until: Date.now() + BUSY_FOR };
    this.present.set(page, now);
    if (!was || was.doing !== now.doing || was.name !== now.name || was.ids.join() !== ids.join()) this.tellBusy();
    clearTimeout(this.sweep);
    this.sweep = setTimeout(() => this.forget(), BUSY_FOR + 50);
    this.sweep.unref?.();
  }
  forget() {
    let gone = false;
    for (const [page, p] of this.present) if (p.until <= Date.now()) { this.present.delete(page); gone = true; }
    if (gone) this.tellBusy();
    if (this.present.size) { this.sweep = setTimeout(() => this.forget(), 1000); this.sweep.unref?.(); }
  }
  /** Who is busy with what: [{ page, name, doing, ids }]. */
  /**
   * An agent named `name` made a request. `watching` is 1 when it opens a watch and -1 when that ends.
   * Pages are told when what they show would change: an agent new, back after a while, or watching.
   */
  agentSeen(name, watching = 0) {
    const was = this.agents.get(name), now = Date.now();
    const agent = { at: now, watching: Math.max(0, (was?.watching ?? 0) + watching) };
    this.agents.set(name, agent);
    if (!was || watching || now - was.at > AGENT_BUSY / 2) this.tell('agents', this.agentsNow());
  }
  /** For pages: who came, how long ago in ms (clocks differ), and who is watching now. */
  agentsNow() {
    const now = Date.now();
    return [...this.agents].map(([name, { at, watching }]) => ({ name, ago: now - at, watching: watching > 0 }));
  }

  whoIsBusy() { return [...this.present].map(([page, { name, doing, ids }]) => ({ page, name, doing, ids })); }
  tellBusy() { this.tell('busy', this.whoIsBusy()); }
  /** Who is writing in or moving item `id`, if anyone: { name, doing }. */
  busyWith(id) { for (const p of this.present.values()) if (p.ids.includes(id)) return p; }
  tell(event, data) { for (const watcher of this.watchers) watcher(event, data); }

  /**
   * ops: { op: 'put', item } | { op: 'patch', id, set, was } | { op: 'del', id }
   * In a patch, null removes a field, and `was` is the text the person started from.
   * Returns the items as saved, null for deleted ones, once they are on disk.
   */
  async apply(ops, { agent, what, feedback = !agent } = {}) {
    const saved = {}, now = Date.now();
    // Check everything first, so a bad change can't leave half of a batch behind.
    const next = new Map();
    const get = (id) => (next.has(id) ? next.get(id) : this.items.get(id));
    const put = (raw) => {
      const item = clean({ ...raw, updatedAt: now });
      if (!item) throw new Error('that item is not valid');
      if (item.type === 'comparison' && !this.comparisons.has(item.id)) throw new Error('Create a comparison first.');
      next.set(item.id, item);
    };
    for (const op of ops) {
      if (op.op === 'del') { if (get(op.id)) next.set(op.id, null); saved[op.id] = null; continue; }
      if (op.op === 'put') {
        // One arrow from a thing to another is enough: a second lies exactly on the first.
        // Two people drawing it at once, or a page that missed the first, get the one there is.
        const it = op.item, twin = it?.type === 'arrow' && !get(it.id)
          && [...new Set([...this.items.keys(), ...next.keys()])].some((id) => { const o = get(id); return o?.type === 'arrow' && o.from === it.from && o.to === it.to; });
        if (twin) { saved[it.id] = null; continue; }
        put({ createdAt: now, ...op.item });
        continue;
      }
      const before = get(op.id);
      if (op.op !== 'patch' || !before) continue; // someone deleted it first
      const text = op.set?.text ?? undefined;
      const theirs = before.text ?? '';
      if ('was' in op && text && theirs && theirs !== op.was && theirs !== text) {
        // Two people rewrote the same words. Keep the other version beside this one.
        const { text: kept, by, agent, y, z } = before;
        put({ id: newId(), type: 'note', text: kept, by, agent, x: before.x + (before.w ?? 240) + 24, y, w: 240, z, createdAt: now });
      }
      put({ ...before, ...op.set, id: before.id, type: before.type });
    }
    const grown = [...next].filter(([id, item]) => item && !this.items.has(id)).length;
    if (grown && this.items.size + grown > MAX_ITEMS) throw new Error(`a board can hold ${MAX_ITEMS} items`);

    const changed = {};
    for (const [id, item] of next) {
      saved[id] = item;
      const old = this.items.get(id);
      changed[id] = [old ?? null, item];
      if (item) this.items.set(id, item); else this.items.delete(id);
    }
    if (next.size && agent) {
      // Kept so a person can take it back: as each thing was, and as the agent left it.
      this.changes.push({ id: newId(), at: now, who: oneLine(agent, 60), what: oneLine(what, 200) || 'changed the board', items: changed });
      this.changes.splice(0, this.changes.length - KEEP_CHANGES);
      this.tell('history', null);
    }
    if (next.size) {
      this.notifications.update(changed, feedback);
      this.tell('items', { put: [...next.values()].filter(Boolean), del: [...next].filter(([, i]) => !i).map(([id]) => id) });
      await this.save();
    }
    return saved;
  }

  /**
   * Adds to `ops` what sections do about them, so it all happens in one change: sections
   * that something left pull their edges back in, the sections in `grow` grow around what
   * they hold, and whatever they grow into is pushed aside. Only the sections named grow:
   * the sizes of things here are guesses, and other sections are as people left them.
   */
  withRoom(ops, grow = []) {
    const now = new Map(this.all().map((i) => [i.id, i])), left = new Set(), sized = new Set();
    for (const op of ops) {
      const id = op.id ?? op.item.id, old = this.items.get(id);
      if (old?.in) left.add(old.in);
      if (old?.type === 'section' && op.set && ('w' in op.set || 'h' in op.set)) sized.add(id); // sized on purpose
      if (op.op === 'del') now.delete(id);
      else now.set(id, op.op === 'put' ? op.item : { ...now.get(id), ...op.set });
    }
    for (const id of sized) left.delete(id);
    const held = new Map([...left].map((id) => [id, this.all().filter((i) => canHold(i) && i.in === id).map(box)]));
    const before = new Map([...left, ...sized].filter((id) => this.items.has(id)).map((id) => [id, box(this.items.get(id))]));
    for (const [id, set] of settle(now.values(), box, { before, held, only: new Set(grow.filter(Boolean)), still: new Set(this.whoIsBusy().flatMap((p) => p.ids)) })) {
      const op = ops.find((o) => (o.id ?? o.item.id) === id && o.op !== 'del');
      if (op) Object.assign(op.item ?? op.set, set); else ops.push({ op: 'patch', id, set });
    }
    return ops;
  }

  /**
   * Takes back what an agent changed (back), or does it again. Only what is still as that
   * change left it is touched, so nothing anyone did since is lost: the rest is listed in
   * `kept`. What it added goes away, unless something was attached to it or it was rewritten.
   */
  async revert(id, back = true) {
    const entry = this.changes.find((e) => e.id === id);
    if (!entry) throw new Refused('that change is not in the history any more', 404);
    if (!!entry.undone === back) throw new Refused(back ? 'that change is undone already' : 'that change is not undone');
    const ops = [], kept = [], going = new Map();
    for (const [id, pair] of Object.entries(entry.items)) {
      const [from, to] = back ? [pair[1], pair[0]] : pair; // from: as it is meant to be now, to: as it will be
      const now = this.items.get(id) ?? null;
      if (!to) {
        if (!now) continue;
        if (from && ['text', 'asset', 'url'].some((k) => now[k] !== from[k])) kept.push(`${label(now)}, which was changed since`);
        else going.set(id, now);
      } else if (!from) {
        if (!now) ops.push({ op: 'put', item: to });
      } else if (!now) {
        kept.push(`${label(to)}, which was deleted since`);
      } else {
        const set = {};
        let skipped = false;
        for (const k of new Set([...Object.keys(from), ...Object.keys(to)])) {
          if (k === 'updatedAt' || from[k] === to[k]) continue;
          if (now[k] === from[k]) set[k] = to[k] ?? null; else skipped = true;
        }
        if (skipped) kept.push(`part of ${label(now)}, which was changed since`);
        if (Object.keys(set).length) ops.push({ op: 'patch', id, set });
      }
    }
    // Something that had comments, arrows or a section's contents added since stays.
    for (let again = true; again;) {
      again = false;
      for (const [id, item] of going) {
        if (!this.all().some((i) => !going.has(i.id) && [i.from, i.to, i.on, i.in, i.re].includes(id))) continue;
        going.delete(id);
        kept.push(`${label(item)}, which has had things added to it since`);
        again = true;
      }
    }
    for (const id of going.keys()) ops.push({ op: 'del', id });
    if (back) entry.undone = Date.now(); else delete entry.undone;
    if (ops.length) await this.apply(ops, { feedback: false }); else await this.save();
    this.tell('history', null);
    return { kept };
  }

  /**
   * Everything that belongs with `ids`: comment pins on them, answers to them, what a section
   * holds, and the arrows that join any of it.
   */
  threadOf(ids) {
    const all = this.all(), out = new Set();
    const take = (id) => {
      const item = this.items.get(id);
      if (!item || out.has(id)) return;
      out.add(id);
      for (const i of all) {
        if (i.on === id || i.re === id || (item.type === 'section' && i.in === id)) take(i.id);
        // Before answers said what they answer: an agent's note it points to, added after it. Not one
        // filed in another section, which was put there to stay.
        if (i.type === 'arrow' && i.from === id) {
          const to = this.items.get(i.to);
          if (to?.agent && to.type !== 'section' && (to.createdAt ?? 0) >= (item.createdAt ?? 0) && (!to.in || to.in === item.in)) take(to.id);
        }
      }
    };
    for (const id of ids) take(id);
    for (const i of all) if (i.type === 'arrow' && (out.has(i.from) || out.has(i.to))) out.add(i.id);
    return [...out].map((id) => this.items.get(id));
  }

  /** Puts `ids` and what belongs with them away from the board, where they can be read and brought back. */
  async settle(ids, by) {
    ids = (Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string' && this.items.has(id));
    if (!ids.length) throw new Refused('there is nothing there to settle', 404);
    const thread = this.threadOf(ids);
    for (const item of thread) {
      const p = this.busyWith(item.id);
      if (p) throw new Refused(`${p.name || 'Someone'} is ${p.doing === 'writing' ? 'writing in' : 'moving'} ${label(item)} right now`);
    }
    const first = [...ids.map((id) => this.items.get(id)), ...thread].find((i) => oneLine(i.text, 1));
    const record = { id: newId(), at: Date.now(), by: oneLine(by, 60) || undefined, title: oneLine(first?.text, 120) || 'Untitled', items: thread };
    this.settled.unshift(record);
    this.settled.splice(KEEP_SETTLED);
    try { await this.apply(this.withRoom(thread.map((i) => ({ op: 'del', id: i.id })))); } catch (err) { this.settled.shift(); throw err; }
    this.tell('history', null);
    return record;
  }

  /** Brings a settled thread back where it was. Returns the ids of what came back. */
  async restore(id) {
    const at = this.settled.findIndex((t) => t.id === id);
    if (at < 0) throw new Refused('that thread is not settled any more', 404);
    const record = this.settled[at], back = new Set(record.items.map((i) => i.id));
    const there = (ref) => this.items.has(ref) || back.has(ref);
    const items = record.items.filter((i) => !this.items.has(i.id))
      .filter((i) => i.type !== 'arrow' || (there(i.from) && there(i.to)))
      .map((i) => (i.in && !there(i.in) ? { ...i, in: undefined } : i)); // its section is gone
    this.settled.splice(at, 1);
    try {
      await this.apply(this.withRoom(items.map((item) => ({ op: 'put', item })), [...new Set(items.map((i) => i.in))]), { feedback: false });
    } catch (err) { this.settled.splice(at, 0, record); throw err; }
    this.tell('history', null);
    return items.map((i) => i.id);
  }

  /** What the History panel shows: agents' changes, newest first, and settled threads. */
  history() {
    return {
      changes: this.changes.slice().reverse().map(({ id, at, who, what, undone, items }) => ({ id, at, who, what, undone: !!undone, ids: Object.keys(items) })),
      settled: this.settled,
    };
  }

  async rename(name) {
    this.name = oneLine(name, 80) || this.name;
    this.tell('name', this.name);
    await this.save();
    return this.name;
  }

  async addAsset(buf) {
    if (buf.length > MAX_ASSET_BYTES) throw new Error('that file is over the 25 MB limit');
    const ext = sniff(buf);
    if (!ext) throw new Error(`that file type is not supported. Use ${SUPPORTED}.`);
    const asset = assetName(buf, ext), file = this.assetPath(asset);
    if (!(await fs.stat(file).catch(() => null))) {
      if (this.bytes + buf.length > MAX_BOARD_BYTES) throw new Error('this board has reached its 500 MB limit');
      this.bytes += buf.length;
      await fs.writeFile(file, buf);
    }
    if (isSound(asset)) return { asset, type: 'audio', w: 300 };
    const size = dimensions(buf, ext) ?? { w: 640, h: ext === 'mp4' || ext === 'webm' ? 360 : 480 };
    const scale = Math.min(1, 360 / Math.max(size.w, size.h));
    return { asset, type: 'image', w: Math.round(size.w * scale) || 360, h: Math.round(size.h * scale) || 270 };
  }

  assetPath(name) { return path.join(this.dir, 'assets', name); }

  /** Resolves when the board as it is now is on disk. Calls during a write share the next one. */
  save() {
    this.unsaved = true;
    this.saving ??= (async () => {
      while (this.unsaved) {
        this.unsaved = false;
        const file = path.join(this.dir, 'board.json');
        await this.#snapshot(file);
        // Local undo still has the deleted widget in memory. Only persist widgets
        // that can be reached again after a restart, including History and Settled.
        const comparisons = [...this.comparisons.values()].filter(({ id }) => this.items.has(id) ||
          this.settled.some(t => t.items.some(i => i.id === id)) || this.changes.some(c => Object.hasOwn(c.items, id)));
        await fs.writeFile(`${file}.tmp`, JSON.stringify({ name: this.name, items: this.all(), settled: this.settled, changes: this.changes, notifications: this.notifications, comparisons }, null, 1));
        await patiently(() => fs.rename(`${file}.tmp`, file));
      }
    })().finally(() => { this.saving = null; });
    return this.saving;
  }

  // Anyone with the link can delete everything, so keep how the board looked
  // before the first change of every hour. To go back, copy one over board.json.
  async #snapshot(file) {
    const hour = new Date().toISOString().slice(0, 13);
    if (this.hour === hour) return;
    this.hour = hour;
    const dir = path.join(this.dir, 'snapshots');
    await fs.mkdir(dir, { recursive: true });
    await fs.copyFile(file, path.join(dir, `${hour}.json`), fs.constants.COPYFILE_EXCL).catch((err) => { if (!['ENOENT', 'EEXIST'].includes(err.code)) throw err; });
    const old = (await fs.readdir(dir)).sort().slice(0, -KEEP_SNAPSHOTS);
    for (const name of old) await fs.rm(path.join(dir, name), { force: true });
  }
}
