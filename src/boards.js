import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes, randomInt } from 'node:crypto';
import { ASSET_NAME, MAX_ASSET_BYTES, SUPPORTED, assetName, dimensions, isSound, sniff } from './images.js';

// The link is the only key to a board, so its id has to be impossible to guess.
const BOARD_ID = /^[A-Za-z0-9]{22}$/;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const newBoardId = () => Array.from({ length: 22 }, () => LETTERS[randomInt(62)]).join('');

const ID = /^[a-z0-9-]{4,40}$/;
const PAGE = /^[A-Za-z0-9_-]{8,40}$/;
const BUSY = ['writing', 'moving'];
const BUSY_FOR = 8000; // pages say they are still busy every 3 seconds
const TYPES = ['note', 'heading', 'image', 'audio', 'link', 'arrow', 'draw', 'pin', 'section'];
const NUMBERS = ['x', 'y', 'w', 'h', 'z', 'size', 'createdAt', 'updatedAt'];
const STRINGS = ['text', 'url', 'asset', 'from', 'to', 'points', 'by', 'on', 'in', 'mark'];
// open: a question waiting for an agent, or a comment pin that isn't resolved.
// fresh: liked, crossed out or locked in, and no agent has seen that yet.
const FLAGS = ['agent', 'open', 'fresh', 'straight'];
const MARKS = ['like', 'no', 'lock'];
const MAX_ITEMS = 10_000;
const MAX_BOARD_BYTES = 500 * 1024 * 1024;
const KEEP_SNAPSHOTS = 200;

export const newId = () => Date.now().toString(36).slice(-6) + randomBytes(3).toString('hex').slice(0, 4);
export const oneLine = (text, max) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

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
  if (item.in && (!ID.test(item.in) || ['section', 'arrow', 'pin'].includes(item.type))) delete item.in; // the section it is in
  if (item.type === 'section' && !(item.w > 0 && item.h > 0)) return null;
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
    return board;
  }

  /** Wait until everything is on disk. */
  async flush() {
    for (const loading of this.loaded.values()) await (await loading)?.saving;
  }
}

export class Board {
  constructor(id, dir, { name, items = [] }) {
    this.id = id;
    this.dir = dir;
    this.name = name;
    this.items = new Map(items.map(clean).filter(Boolean).map((i) => [i.id, i]));
    this.bytes = 0;
    this.watchers = new Set(); // called with (event, data) on every change
    this.present = new Map();  // page -> { name, doing, ids, until }: who is busy with what, never saved
    this.flagged = new Map();  // item id -> when it began to need an agent, for the inbox watch
    this.inboxShownAt = 0;     // when an agent last read the inbox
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
  async apply(ops) {
    const saved = {}, now = Date.now();
    // Check everything first, so a bad change can't leave half of a batch behind.
    const next = new Map();
    const get = (id) => (next.has(id) ? next.get(id) : this.items.get(id));
    const put = (raw) => {
      const item = clean({ ...raw, updatedAt: now });
      if (!item) throw new Error('that item is not valid');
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

    for (const [id, item] of next) {
      saved[id] = item;
      const old = this.items.get(id);
      // When it started to need an agent: asked, marked, or its words changed while it waits.
      if (item && (item.open || item.fresh) && (!old || ['open', 'fresh', 'mark', 'text'].some((k) => old[k] !== item[k]))) this.flagged.set(id, now);
      if (!item || !(item.open || item.fresh)) this.flagged.delete(id);
      if (item) this.items.set(id, item); else this.items.delete(id);
    }
    if (next.size) {
      this.tell('items', { put: [...next.values()].filter(Boolean), del: [...next].filter(([, i]) => !i).map(([id]) => id) });
      await this.save();
    }
    return saved;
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
        await fs.writeFile(`${file}.tmp`, JSON.stringify({ name: this.name, items: this.all() }, null, 1));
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
