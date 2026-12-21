import { arrowPath, ellipse, round, strokePath } from './geometry.js';
import { replySpot } from './layout.js';
import { find } from './search.js';
import { connection } from './connection.js';
import { comparison } from './compare.js';
import { corrections, dictate, vocabularyHint } from './dictation.js';
import { HEAD, PAD, canHold, inside, sectionFor, settle as makeRoom, smallest, tidied } from './sections.js';

const $ = (sel) => document.querySelector(sel);
const SVG = 'http://www.w3.org/2000/svg';
const board = $('#board'), world = $('#world'), layer = $('#items'), sectionLayer = $('#sections'), pinLayer = $('#pins'), lines = $('#lines'), ink = $('#ink');
const mac = /Mac|iPhone|iPad/.test(navigator.platform);

const items = new Map();   // id -> item, as shown
const els = new Map();     // id -> element
const selected = new Set();
const view = { x: 0, y: 0, k: 1 };
let boardName = '', tool = 'select', editing = null, gesture = null;
const searchBox = $('#search'), searchInput = $('#search input'), searchCount = $('#search output');
let found = [], foundAt = -1, foundIds = new Set(); // what a search matches, and which one is shown
const base = location.pathname.replace(/\/$/, ''), viewKey = `view:${base}`;
const recall = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const remember = (key, value) => { try { localStorage.setItem(key, value); } catch { /* storage is off */ } };
let me = recall('name') ?? '';

const newId = () => Date.now().toString(36).slice(-6) + Math.random().toString(16).slice(2, 6).padEnd(4, '0');
const isLine = (i) => i.type === 'arrow' || i.type === 'draw';
const isWaiting = (i) => i.type === 'note' && i.open; // tagged "Waiting for agent"

// ---------------------------------------------------------------- saving

const queue = [];            // changes the server hasn't confirmed yet
const held = new Map();      // updates from others that arrived while we were busy
const undoStack = [], redoStack = [];
let sending = false;

function strip(item) { const plain = { ...item }; delete plain.updatedAt; return plain; }
function applyLocal(op) {
  if (op.op === 'del') { items.delete(op.id); selected.delete(op.id); }
  else if (op.op === 'put') items.set(op.item.id, { by: me, ...op.item });
  else {
    const item = items.get(op.id);
    if (!item) return;
    const next = { ...item, ...op.set };
    for (const k in next) if (next[k] === null) delete next[k];
    items.set(op.id, next);
  }
}
function inverse(op) {
  const before = items.get(op.op === 'put' ? op.item.id : op.id);
  if (op.op === 'put') return before ? { op: 'put', item: strip(before) } : { op: 'del', id: op.item.id };
  if (!before) return null;
  if (op.op === 'del') return { op: 'put', item: strip(before) };
  return { op: 'patch', id: op.id, set: Object.fromEntries(Object.keys(op.set).map((k) => [k, before[k] ?? null])) };
}
/**
 * Every change goes through here: show it, remember how to undo it, save it. Then sections
 * grow around what they hold and make room, as part of the same change.
 * from: section id -> the box it grew from, for sections that are new.
 */
function change(ops, { undo = true, fit = true, from } = {}) {
  if (!ops.length) return;
  const was = fit && new Map([...items.values()].filter((i) => i.type === 'section').map((s) => [s.id, { x: s.x, y: s.y, w: s.w, h: s.h }]));
  if (was && from) for (const [id, b] of from) was.set(id, b);
  const held = new Map(); // what each section held before, so it can shrink when things leave
  if (fit) for (const i of items.values()) if (canHold(i) && was.has(i.in)) held.set(i.in, [...held.get(i.in) ?? [], boxOf(i)]);
  const back = [];
  for (const op of ops) { const inv = inverse(op); if (inv) back.unshift(inv); applyLocal(op); }
  belong(ops);
  if (undo) { undoStack.push(back); redoStack.length = 0; if (undoStack.length > 200) undoStack.shift(); }
  queue.push(...ops);
  flush();
  render();
  if (fit) {
    const room = [...makeRoom(items.values(), boxOf, { before: was, held, still: new Set(others.keys()) })].map(([id, set]) => ({ op: 'patch', id, set }));
    if (room.length) back.unshift(...change(room, { undo: false, fit: false }));
  }
  return back;
}
/** Whatever lands with its middle in a section is in it, and whatever leaves is not. */
function belong(ops) {
  const sections = [...items.values()].filter((i) => i.type === 'section');
  for (const op of ops) {
    const item = op.op !== 'del' && items.get(op.item?.id ?? op.id);
    if (!canHold(item) || (op.op === 'patch' && !['x', 'y', 'w', 'h', 'in'].some((k) => k in op.set))) continue;
    const want = sectionFor(sections, boxOf(item), item.in) ?? null;
    if ((item.in ?? null) === want) continue;
    if (want) item.in = want; else delete item.in;
    if (op.op === 'put') { if (want) op.item.in = want; else delete op.item.in; } else op.set.in = want;
  }
}
function step(from, to) {
  const ops = from.pop();
  if (!ops) return;
  to.push(change(ops, { undo: false, fit: false })); // the steps already hold how sections grew or shrank
}
async function api(path, body, type = 'application/json') {
  const res = await fetch(`${base}/${path}`, { method: 'POST', headers: { 'content-type': type }, body });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error), { refused: true, status: res.status });
  return data;
}
async function flush() {
  if (sending) return;
  sending = true;
  while (queue.length) {
    const batch = queue.slice();
    try {
      const { saved } = await api('ops', JSON.stringify({ ops: batch }));
      queue.splice(0, batch.length);
      let dropped = false;
      for (const [id, item] of Object.entries(saved)) {
        if (item && items.has(id)) items.get(id).updatedAt = item.updatedAt;
        // Not saved: someone else drew the same arrow first, and theirs is the one kept.
        else if (item === null && items.has(id) && batch.some((op) => op.op === 'put' && op.item.id === id)) { items.delete(id); selected.delete(id); dropped = true; }
      }
      if (dropped) render();
    } catch (err) {
      if (err.refused) { queue.splice(0, batch.length); toast(`That change wasn't saved: ${err.message}.`); load(); break; }
      setConnected(false);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  sending = false;
  release();
}

// Never replace something under the person's hands. Hold it until they are done.
const busy = (id) => queue.some((op) => (op.item?.id ?? op.id) === id) || editing === id || (gesture?.ids?.has(id) ?? false);
function receive({ put, del }) {
  for (const item of put) held.set(item.id, item);
  for (const id of del) held.set(id, null);
  release();
}
function release() {
  let touched = false;
  for (const [id, item] of held) {
    if (busy(id)) continue;
    held.delete(id);
    if (item) {
      if ((items.get(id)?.updatedAt ?? 0) > item.updatedAt) continue;
      items.set(id, item);
    } else { items.delete(id); selected.delete(id); }
    touched = true;
  }
  if (touched) { render(); if (autoFit) fit(); }
}

// ---------------------------------------------------------------- who is busy with what

// Everyone sees what the others are writing in or moving, and nobody can move, rewrite or
// delete it until they are done. Nothing of this is saved: pages say it again every few
// seconds while it is true, and the server forgets a page that stops.
const page = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
const others = new Map(); // item id -> { page, name, doing } for what other people have in hand
let told = '', toldAt = 0;
function myBusy() {
  if (editing && editing !== draft) return { doing: 'writing', ids: [editing] }; // a draft is not on the board yet
  if ((gesture?.kind === 'move' || gesture?.kind === 'resize') && gesture.moved) return { doing: 'moving', ids: [...gesture.ids] };
  return { ids: [] };
}
function announce() {
  const now = myBusy(), key = JSON.stringify([now.doing, now.ids, me]);
  if (key === told && (!now.ids.length || Date.now() - toldAt < 3000)) return;
  told = key; toldAt = Date.now();
  fetch(`${base}/busy`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page, name: me, ...now }), keepalive: true }).catch(() => {});
}
/** Someone else who is writing in or moving one of `ids`, if anyone. */
function inUse(ids) { for (const id of ids) if (others.has(id)) return others.get(id); }
/** Says so, if someone else has one of `ids` in hand, and tells whether they do. */
function taken(ids) {
  const who = inUse(ids);
  if (who) toast(`${who.name || 'Someone'} is ${who.doing === 'writing' ? 'writing in' : 'moving'} this. Wait until they are done.`);
  return !!who;
}
const hue = (text) => [...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
function showWho(el, id) {
  const who = others.get(id);
  el.classList.toggle('is-busy', !!who);
  let label = el.querySelector(':scope > .who');
  if (!who) { if (label) label.hidden = true; return; }
  label ??= tag('div', 'who', el);
  label.hidden = false;
  label.textContent = `${who.name || 'Someone'} is ${who.doing}`;
  el.style.setProperty('--who', `hsl(${hue(who.page)} 70% 45%)`);
}

// ---------------------------------------------------------------- drawing the board

const resolved = new Map();   // item id -> how many resolved pins it has
const unfolded = new Set();   // items whose resolved pins are showing
let stacking = new Map();     // item id -> z-index

function render() {
  if (!searchBox.hidden) search(searchInput.value, { keep: true }); // the board changed under the search
  const visible = [...items.values()].filter((i) => !isLine(i) && i.type !== 'pin');
  // Small whole numbers for stacking, since z is a timestamp.
  stacking = new Map(visible.sort((a, b) => (a.z ?? 0) - (b.z ?? 0)).map((i, n) => [i.id, n + 1]));
  resolved.clear();
  for (const i of items.values()) if (i.type === 'pin' && i.on && !i.open) resolved.set(i.on, (resolved.get(i.on) ?? 0) + 1);
  for (const [id, el] of els) if (!items.has(id)) unbuild(id, el);
  for (const item of items.values()) {
    let el = els.get(item.id);
    // A picture, video or sound swapped for another one is built again around the new file.
    if (el && el.built !== builtFor(item)) { unbuild(item.id, el); el = null; }
    if (!el) { el = build(item); el.built = builtFor(item); els.set(item.id, el); }
    if (!isLine(item)) paint(el, item);
  }
  measure();
  for (const item of items.values()) if (isLine(item)) paintLine(els.get(item.id), item);
  const count = visible.length;
  const open = [...items.values()].filter(isWaiting).length;
  $('#open-marks').hidden = !open;
  $('#open-marks').textContent = `${open} open ${open === 1 ? 'mark' : 'marks'}`;
  $('#title span').textContent = `${count} ${count === 1 ? 'item' : 'items'}`;
  $('#empty').hidden = items.size > 0;
  renderActions();
  drawMap();
}

// Sizes are read once per render. Reading them between writes would make the
// browser lay out the whole board again for every arrow.
const sizes = new Map();
function measure() {
  sizes.clear();
  for (const [id, el] of els) if (!isLine(items.get(id)) && items.get(id).type !== 'pin') sizes.set(id, { w: el.offsetWidth, h: el.offsetHeight });
}
/** The cheap version of render, for things that only changed place. */
function reposition(ids) {
  for (const id of ids) {
    const item = items.get(id);
    if (!item || isLine(item)) continue;
    if (item.type === 'pin') paintPin(els.get(id), item, selected.has(id));
    else els.get(id).style.transform = `translate(${item.x}px, ${item.y}px)`;
  }
  for (const i of items.values()) if (isLine(i) && (ids.has(i.id) || ids.has(i.from) || ids.has(i.to))) paintLine(els.get(i.id), i);
  placeActions();
  drawMap();
}

// Videos loop silently like GIFs, but only while they can be seen. Their sound is
// one click away, and is only for this person: nobody else hears it.
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const onScreen = new IntersectionObserver((seen) => {
  for (const { target, isIntersecting } of seen) {
    if (isIntersecting && !calm.matches) target.play().catch(() => {}); else target.pause();
  }
});

const builtFor = (item) => `${item.type} ${item.asset ?? ''}`;
function unbuild(id, el) {
  if (el.classList.contains('comparison')) compare.unmount(el, id);
  const v = el.querySelector('video'); if (v) { onScreen.unobserve(v); v.removeAttribute('src'); v.load(); }
  const a = el.querySelector('audio'); if (a) { a.pause(); a.removeAttribute('src'); a.load(); }
  el.remove(); els.delete(id);
}

function tag(name, cls, parent) {
  const el = document.createElement(name);
  if (cls) el.className = cls;
  parent?.append(el);
  return el;
}
function build(item) {
  if (isLine(item)) {
    const g = document.createElementNS(SVG, 'g');
    g.dataset.id = item.id;
    for (const c of item.type === 'arrow' ? ['shaft', 'head', 'hit'] : ['stroke', 'hit']) {
      const p = document.createElementNS(SVG, 'path');
      p.setAttribute('class', c);
      g.append(p);
    }
    (item.type === 'arrow' ? lines : ink).append(g);
    return g;
  }
  const el = tag('div', '', { pin: pinLayer, section: sectionLayer }[item.type] ?? layer);
  el.dataset.id = item.id;
  if (item.type === 'pin') return buildPin(el, item.id);
  const frame = item.type === 'image' ? tag('div', 'frame', el) : el;
  if (item.type === 'image') {
    const video = /\.(mp4|webm)$/.test(item.asset);
    const media = tag(video ? 'video' : 'img', '', frame);
    media.src = `${base}/assets/${item.asset}`;
    if (video) { media.loop = media.muted = media.playsInline = true; media.preload = 'metadata'; onScreen.observe(media); soundButton(frame, media); } else { media.draggable = false; media.decoding = 'async'; }
  }
  if (item.type === 'audio') buildPlayer(el, item);
  if (item.type === 'section') tag('div', 'words', tag('div', 'label', el)); // the title is the handle
  const words = el.querySelector('.words') ?? tag('div', 'words', el);
  if (item.type === 'comparison') compare.mount(el, item.id);
  words.dataset.hint = { image: 'Add a caption', audio: 'Add a title', section: 'Name this section', link: '', note: 'Write something', heading: 'Heading' }[item.type];
  if (item.type === 'link') tag('div', 'url', el);
  if (item.type === 'note') { const foot = tag('div', 'foot', el); tag('span', 'by', foot); tag('span', 'waiting', foot).textContent = 'Waiting for agent'; }
  tag('div', 'mark', frame);
  const badges = tag('div', 'badges', frame);
  tag('span', 'locked', badges).textContent = 'Locked';
  const folded = tag('button', 'folded', badges);
  folded.title = 'Show or hide resolved comments';
  folded.onclick = () => { unfolded.has(item.id) ? unfolded.delete(item.id) : unfolded.add(item.id); render(); };
  tag('div', 'grip', el);
  return el;
}
function buildPin(el, id) {
  el.insertAdjacentHTML('beforeend', '<svg class="needle" viewBox="0 0 24 32" aria-hidden="true"><path d="M12 31C12 31 22 18.5 22 11.5A10 10 0 002 11.5C2 18.5 12 31 12 31Z"/><circle cx="12" cy="11.5" r="3.6"/></svg>');
  const bubble = tag('div', 'bubble', el);
  tag('div', 'words', bubble).dataset.hint = 'Write a comment';
  const foot = tag('div', 'foot', bubble);
  tag('span', 'by', foot);
  const answer = tag('button', '', foot), resolve = tag('button', 'resolve', foot), put = tag('button', '', foot), bin = tag('button', '', foot);
  answer.textContent = 'Reply';
  answer.title = 'Answer it with a note (R)';
  answer.onclick = () => reply(id);
  put.textContent = 'Settle';
  put.title = 'Put it away in History, with what answers it';
  put.onclick = () => { stopEditing(); settleThread([id]); };
  resolve.onclick = () => { stopEditing(); const i = items.get(id); if (i) change([{ op: 'patch', id, set: { open: i.open ? null : true } }]); };
  bin.textContent = 'Delete';
  bin.onclick = () => { stopEditing(); if (items.has(id)) remove([id]); };
  return el;
}
function paint(el, item) {
  const sel = selected.has(item.id);
  if (item.type === 'pin') return paintPin(el, item, sel);
  el.className = `item ${item.type}${item.agent ? ' agent' : ''}${item.mark ? ` is-${item.mark}` : ''}${sel ? ' selected' : ''}${sel && selected.size === 1 ? ' only' : ''}${editing === item.id ? ' editing' : ''}${foundIds.has(item.id) ? ' found' : ''}`;
  el.style.transform = `translate(${item.x}px, ${item.y}px)`;
  el.style.zIndex = stacking.get(item.id) ?? 0;
  if (item.type !== 'heading') el.style.width = `${item.w ?? 240}px`;
  if (item.type === 'section' || item.type === 'comparison') el.style.height = `${item.h}px`;
  const words = el.querySelector('.words');
  if (editing !== item.id) {
    const text = item.text || (item.type === 'link' ? hostOf(item.url) : '');
    if (words.textContent !== text) words.textContent = text;
  }
  if (item.type === 'heading') words.style.fontSize = `${item.size ?? 40}px`;
  showWho(el, item.id);
  if (item.type === 'image') {
    const media = el.querySelector('img, video');
    media.style.aspectRatio = `${item.w} / ${item.h}`;
    if (media.tagName === 'VIDEO') media.controls = sel && selected.size === 1;
  }
  const done = resolved.get(item.id) ?? 0, folded = el.querySelector('.folded');
  folded.hidden = !done;
  folded.textContent = `${done} ✓`;
  if (item.type === 'link') el.querySelector('.url').textContent = item.url.replace(/^https?:\/\/(www\.)?/, '');
  if (item.type === 'note') {
    el.querySelector('.foot').hidden = editing !== item.id && !item.by && !item.open;
    el.querySelector('.by').textContent = item.by ?? '';
    el.querySelector('.waiting').hidden = !item.open;
  }
}
function paintPin(el, item, sel) {
  el.className = `item pin${item.open ? '' : ' resolved'}${sel ? ' selected' : ''}${editing === item.id ? ' editing' : ''}${foundIds.has(item.id) ? ' found' : ''}`;
  el.style.left = `${item.x}px`; el.style.top = `${item.y}px`;
  el.hidden = !item.open && !sel && items.has(item.on) && !unfolded.has(item.on);
  const words = el.querySelector('.words');
  if (editing !== item.id && words.textContent !== (item.text ?? '')) words.textContent = item.text ?? '';
  el.querySelector('.by').textContent = item.by ?? '';
  el.querySelector('.resolve').textContent = item.open ? 'Resolve' : 'Reopen';
  showWho(el, item.id);
}

// ---------------------------------------------------------------- sound

const ICON = {
  play: '<svg class="start" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2v13.6a.8.8 0 001.2.7l10.6-6.8a.8.8 0 000-1.4L9.2 4.5a.8.8 0 00-1.2.7z"/></svg>'
    + '<svg class="stop" viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 5h4v14h-4zM13.5 5h4v14h-4z"/></svg>',
  sound: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 9.5h3.5L11.5 5.5v13L7 14.5H3.5z"/>'
    + '<path class="muted" d="M15.5 9.5l5 5M20.5 9.5l-5 5"/><path class="loud" d="M15 9a4.2 4.2 0 010 6M17.8 6.3a8 8 0 010 11.4"/></svg>',
};
const clock = (s) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '–:––');

/** One thing makes sound at a time: starting one quiets the others. */
function hush(except) {
  for (const m of layer.querySelectorAll('audio, video')) {
    if (m === except) continue;
    if (m.tagName === 'AUDIO' || m.closest('.comparison')) m.pause(); else m.muted = true;
  }
}

function soundButton(frame, video) {
  const b = tag('button', 'sound', frame);
  b.innerHTML = ICON.sound;
  const show = () => {
    b.classList.toggle('on', !video.muted);
    b.title = video.muted ? 'Turn sound on' : 'Turn sound off';
    b.setAttribute('aria-label', b.title);
  };
  b.onclick = () => {
    video.muted = !video.muted;
    if (!video.muted && video.paused) video.play().catch(() => {});
  };
  video.addEventListener('volumechange', () => { if (!video.muted) hush(video); show(); }); // its own controls can unmute it too
  // Most short clips have no sound at all. Hide the button once the browser can tell.
  const check = () => {
    const none = video.audioTracks ? !video.audioTracks.length
      : 'mozHasAudio' in video ? !video.mozHasAudio
        : 'webkitAudioDecodedByteCount' in video && video.currentTime > .6 ? !video.webkitAudioDecodedByteCount : null;
    if (none === null) return;
    b.hidden = none;
    video.removeEventListener('timeupdate', check);
  };
  video.addEventListener('timeupdate', check);
  show();
}

// Waveforms are worked out here from the sound itself, once per file, only for what is in view.
const waves = new Map();
function waveOf(url) {
  if (!waves.has(url)) waves.set(url, (async () => {
    const data = await (await fetch(url)).arrayBuffer();
    const pcm = (await new OfflineAudioContext(1, 1, 8000).decodeAudioData(data)).getChannelData(0);
    const bars = 72, size = Math.max(1, Math.floor(pcm.length / bars)), peaks = [];
    for (let n = 0; n < bars; n++) {
      let sum = 0;
      for (let i = n * size; i < Math.min(pcm.length, (n + 1) * size); i++) sum += pcm[i] * pcm[i];
      peaks.push(Math.sqrt(sum / size));
    }
    const top = Math.max(...peaks) || 1;
    return peaks.map((p) => Math.sqrt(p / top));
  })().catch(() => null));
  return waves.get(url);
}
const wavePath = (peaks) => peaks.map((p, n) => { const h = Math.max(4, p * 92); return `M${n * 3},${50 - h / 2}h1.8v${h}h-1.8z`; }).join('');
const inView = new IntersectionObserver((seen) => {
  for (const { target, isIntersecting } of seen) if (isIntersecting) { inView.unobserve(target); target.drawWave(); }
});

function buildPlayer(el, item) {
  const player = tag('div', 'player', el), url = `${base}/assets/${item.asset}`;
  const audio = tag('audio', '', player);
  audio.src = url; audio.preload = 'metadata';
  const play = tag('button', 'play', player);
  play.innerHTML = ICON.play;
  play.setAttribute('aria-label', 'Play');
  const track = tag('div', 'track', player);
  tag('div', 'words', track);
  const seek = tag('div', 'seek', track);
  seek.innerHTML = '<svg viewBox="0 0 216 100" preserveAspectRatio="none" aria-hidden="true"><path/></svg>'.repeat(2);
  const [wave, done] = seek.querySelectorAll('svg');
  done.classList.add('done');
  const time = tag('div', 'time', track), now = tag('span', '', time), total = tag('span', '', time);
  const draw = (peaks) => { const d = wavePath(peaks); for (const svg of [wave, done]) svg.firstChild.setAttribute('d', d); };
  draw(Array(72).fill(0));

  const show = () => {
    seek.style.setProperty('--played', audio.duration ? audio.currentTime / audio.duration : 0);
    now.textContent = clock(audio.currentTime);
    total.textContent = clock(audio.duration);
  };
  const tick = () => { show(); if (!audio.paused) requestAnimationFrame(tick); };
  play.onclick = () => (audio.paused ? audio.play().catch(() => toast("This sound can't be played in this browser.")) : audio.pause());
  audio.onplay = () => { hush(audio); player.classList.add('playing'); play.setAttribute('aria-label', 'Pause'); tick(); };
  audio.onpause = () => { player.classList.remove('playing'); play.setAttribute('aria-label', 'Play'); show(); };
  audio.ondurationchange = audio.ontimeupdate = show;
  audio.onerror = () => { total.textContent = "Can't play this here"; };

  // Click or drag along the waveform to jump.
  const jump = (e) => {
    const r = seek.getBoundingClientRect();
    if (audio.duration) audio.currentTime = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * audio.duration;
    show();
  };
  seek.onpointerdown = (e) => { if (tool !== 'select' || e.button !== 0 || space) return; seek.setPointerCapture(e.pointerId); jump(e); };
  seek.onpointermove = (e) => { if (seek.hasPointerCapture(e.pointerId)) jump(e); };

  // Long recordings would take a lot of memory to measure, so they get a plain line.
  player.drawWave = () => {
    const go = () => { if (audio.duration < 20 * 60) waveOf(url).then((peaks) => peaks && draw(peaks)); };
    if (audio.readyState) go(); else audio.addEventListener('loadedmetadata', go, { once: true });
  };
  inView.observe(player);
  show();
}

const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };

const boxOf = (i) => ({ x: i.x, y: i.y, w: sizes.get(i.id)?.w ?? i.w ?? 240, h: sizes.get(i.id)?.h ?? i.h ?? 100 });
function rect(id) {
  const item = items.get(id), size = item.type === 'draw' ? item : sizes.get(id);
  return { x: item.x, y: item.y, w: size?.w ?? 0, h: size?.h ?? 0 };
}
function paintLine(g, item) {
  g.setAttribute('class', `${item.type}${item.agent ? ' agent' : ''}${selected.has(item.id) ? ' selected' : ''}`);
  const [first, second, hit] = g.children;
  if (item.type === 'draw') {
    g.setAttribute('transform', `translate(${item.x} ${item.y})`);
    const d = strokePath(item.points);
    if (first.getAttribute('d') !== d) { first.setAttribute('d', d); second.setAttribute('d', d); }
    return;
  }
  const ok = items.has(item.from) && items.has(item.to);
  g.style.display = ok ? '' : 'none';
  if (!ok) return;
  const { shaft, head } = arrowPath(rect(item.from), rect(item.to), item.straight);
  first.setAttribute('d', shaft); second.setAttribute('d', head); hit.setAttribute('d', shaft);
}
// ---------------------------------------------------------------- moving around

const toWorld = (sx, sy) => ({ x: (sx - view.x) / view.k, y: (sy - view.y) / view.k });
const middle = () => toWorld(innerWidth / 2, innerHeight / 2);
let settle, shownZoom, saveView, autoFit = true; // show everything until the person moves
function setView(x, y, k) {
  Object.assign(view, { x, y, k: Math.min(4, Math.max(.04, k)) });
  world.classList.add('moving'); // its own layer while it moves, sharp text when it stops
  clearTimeout(settle);
  settle = setTimeout(() => world.classList.remove('moving'), 200);
  world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`;
  // Inherited by every item, so only touch it when the zoom really changed.
  if (shownZoom !== view.k) board.style.setProperty('--s', 1 / (shownZoom = view.k));
  let gap = 22 * view.k;
  while (gap < 14) gap *= 2; // fewer dots when zoomed out, instead of a gray haze
  board.style.backgroundSize = `${gap}px ${gap}px`;
  board.style.backgroundPosition = `${view.x}px ${view.y}px`;
  $('#zoom-level').textContent = `${Math.round(view.k * 100)}%`;
  placeActions();
  drawMap();
  clearTimeout(saveView);
  if (autoFit) return;
  saveView = setTimeout(() => remember(viewKey, JSON.stringify(view)), 300);
}
function zoomAt(sx, sy, factor) {
  const k = Math.min(4, Math.max(.04, view.k * factor)), f = k / view.k;
  setView(sx - (sx - view.x) * f, sy - (sy - view.y) * f, k);
}
function bounds(ids) {
  const r = [...ids].filter((id) => items.get(id)?.type !== 'arrow').map(rect);
  if (!r.length) return null;
  const x = Math.min(...r.map((b) => b.x)), y = Math.min(...r.map((b) => b.y));
  return { x, y, w: Math.max(...r.map((b) => b.x + b.w)) - x, h: Math.max(...r.map((b) => b.y + b.h)) - y };
}
/** Shows `ids` whole, in the window left of `right` pixels taken by a panel. */
function fit(ids = items.keys(), right = 0) {
  const b = bounds(ids), wide = innerWidth - right;
  if (!b) return setView(wide / 2, innerHeight / 2, 1);
  const k = Math.min(1.25, (wide - 120) / b.w, (innerHeight - 190) / b.h);
  setView(wide / 2 - (b.x + b.w / 2) * k, innerHeight / 2 - 10 - (b.y + b.h / 2) * k, k);
}
board.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && !e.metaKey && e.target.closest('.review')) return;
  e.preventDefault();
  const unit = e.deltaMode === 1 ? 18 : 1;
  if (e.ctrlKey || e.metaKey) zoomAt(e.clientX, e.clientY, Math.exp(-Math.max(-60, Math.min(60, e.deltaY * unit)) * .009));
  else if (e.shiftKey && !e.deltaX) setView(view.x - e.deltaY * unit, view.y, view.k);
  else setView(view.x - e.deltaX * unit, view.y - e.deltaY * unit, view.k);
}, { passive: false });

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => drawMap());
const map = $('#map canvas'), mapCtx = map.getContext('2d');
let mapQueued = false, mapArea = null;
function drawMap() {
  if (mapQueued) return;
  mapQueued = true;
  requestAnimationFrame(() => {
    mapQueued = false;
    mapCtx.clearRect(0, 0, map.width, map.height);
    const b = bounds(items.keys());
    if (!b) return;
    const a = toWorld(0, 0), z = toWorld(innerWidth, innerHeight);
    const x0 = Math.min(b.x, a.x), y0 = Math.min(b.y, a.y), x1 = Math.max(b.x + b.w, z.x), y1 = Math.max(b.y + b.h, z.y);
    const k = Math.min(map.width / (x1 - x0), map.height / (y1 - y0)) * .94;
    const ox = (map.width - (x1 - x0) * k) / 2 - x0 * k, oy = (map.height - (y1 - y0) * k) / 2 - y0 * k;
    mapArea = { k, ox, oy };
    const css = getComputedStyle(document.documentElement), c = (n) => css.getPropertyValue(n);
    mapCtx.strokeStyle = c('--line'); mapCtx.lineWidth = 1.5;
    for (const i of items.values()) if (i.type === 'section') mapCtx.strokeRect(i.x * k + ox, i.y * k + oy, i.w * k, i.h * k);
    for (const i of items.values()) {
      if (isLine(i) || i.type === 'pin' || i.type === 'section') continue;
      const r = rect(i.id);
      mapCtx.fillStyle = i.type === 'note' ? c(i.agent ? '--agent-edge' : '--person-edge') : c('--line');
      mapCtx.fillRect(r.x * k + ox, r.y * k + oy, Math.max(2, r.w * k), Math.max(2, r.h * k));
    }
    mapCtx.strokeStyle = c('--select'); mapCtx.lineWidth = 3;
    mapCtx.strokeRect(a.x * k + ox, a.y * k + oy, (z.x - a.x) * k, (z.y - a.y) * k);
  });
}
function mapJump(e) {
  if (!mapArea || !e.buttons) return;
  const r = map.getBoundingClientRect();
  const x = ((e.clientX - r.left) * map.width / r.width - mapArea.ox) / mapArea.k, y = ((e.clientY - r.top) * map.height / r.height - mapArea.oy) / mapArea.k;
  setView(innerWidth / 2 - x * view.k, innerHeight / 2 - y * view.k, view.k);
}
map.addEventListener('pointerdown', (e) => { map.setPointerCapture(e.pointerId); mapJump(e); });
map.addEventListener('pointermove', mapJump);
$('#zoom-in').onclick = () => zoomAt(innerWidth / 2, innerHeight / 2, 1.25);
$('#zoom-out').onclick = () => zoomAt(innerWidth / 2, innerHeight / 2, .8);
$('#zoom-level').onclick = () => fit();
addEventListener('resize', () => setView(view.x, view.y, view.k));

// ---------------------------------------------------------------- tools

const TOOLS = [
  ['select', 'Select', 'V', 'M5 3l13 8-6 1.5L9 18z'],
  ['hand', 'Move around', 'H', 'M8 12V5.5a1.5 1.5 0 013 0V11V4.5a1.5 1.5 0 013 0V11V6a1.5 1.5 0 013 0v7c0 4-2 7-6 7-3 0-4.5-1.5-6-4l-2-3.5a1.5 1.5 0 012.5-1.5z'],
  ['draw', 'Draw', 'D', 'M4 20l1-5L16 4l4 4L9 19zM14 6l4 4'],
  ['pin', 'Comment', 'C', 'M12 21s7-6.8 7-11.5a7 7 0 00-14 0C5 14.2 12 21 12 21zM12 12a2.5 2.5 0 100-5 2.5 2.5 0 000 5z'],
  ['circle', 'Circle what you like', 'O', 'M12 5.5c5 0 9 2.9 9 6.5s-4 6.5-9 6.5-9-2.9-9-6.5 4-6.5 9-6.5z'],
  ['note', 'Note', 'N', 'M4 4h16v11l-5 5H4zM15 20v-5h5'],
  ['heading', 'Heading', 'T', 'M5 6V4h14v2M12 4v16M9 20h6'],
  ['section', 'Section', 'S', 'M3.5 4.5h17v15h-17zM6.5 8.5h6'],
  ['arrow', 'Arrow', 'A', 'M5 19L19 5M10 5h9v9'],
  ['image', 'Image, video or sound', 'I', 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5h.01'],
];
for (const [id, label, key, d] of TOOLS) {
  const b = tag('button', '', $('#tools'));
  b.dataset.tool = id; b.title = `${label} (${key})`; b.setAttribute('aria-label', label);
  b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  b.onclick = () => setTool(id);
  if (id === 'hand') tag('i', '', $('#tools'));
}
function setTool(id) {
  if (id === 'image') { $('#file').click(); return; }
  tool = id;
  board.dataset.tool = id;
  for (const b of $('#tools').querySelectorAll('button')) b.setAttribute('aria-pressed', b.dataset.tool === id);
}
$('#file').onchange = async (e) => { await addFiles([...e.target.files], middle()); e.target.value = ''; };

// ---------------------------------------------------------------- pointer

const pointers = new Map();
let space = false;
const idAt = (e) => e.target.closest?.('[data-id]')?.dataset.id;

board.addEventListener('pointerdown', (e) => {
  if (!space && tool === 'select' && e.target.closest('.review')) return;
  if (e.target.closest('button')) return; // resolve, delete, badges and players are real buttons
  if (tool === 'select' && !space && e.target.closest('.seek')) return; // the waveform jumps through the sound
  const id = idAt(e);
  if (editing && id === editing) return;
  stopEditing();
  if (e.target.closest('video') && selected.has(id)) return; // let its controls work
  board.focus({ preventScroll: true });
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) { cancelGesture(); gesture = { kind: 'pinch' }; return; }
  if (pointers.size > 2) return;
  board.setPointerCapture(e.pointerId);
  const p = toWorld(e.clientX, e.clientY);
  const start = { sx: e.clientX, sy: e.clientY, p, moved: false };

  if (e.button === 1 || space || tool === 'hand') { e.preventDefault(); board.classList.add('panning'); gesture = { ...start, kind: 'pan', vx: view.x, vy: view.y }; return; }
  if (e.button !== 0) return;
  if (tool === 'pin') { e.preventDefault(); gesture = { ...start, kind: 'place', on: id }; return; }
  if (tool === 'circle') { gesture = { ...start, kind: 'circle', on: id, el: ghost('lasso', ink, 'draw') }; return; }
  if (tool === 'note' || tool === 'heading') { e.preventDefault(); gesture = { ...start, kind: 'place' }; return; }
  if (tool === 'section') { e.preventDefault(); gesture = { ...start, kind: 'frame' }; return; }
  if (tool === 'draw') { gesture = { ...start, kind: 'draw', points: [p] }; gesture.el = ghost('stroke', ink, 'draw'); return; }
  if (tool === 'arrow') {
    if (!id) return toast('Arrows connect two things. Drag from one to the other.');
    gesture = { ...start, kind: 'arrow', from: id, el: ghost('shaft', lines, 'arrow') };
    return;
  }
  if (e.target.classList.contains('grip')) {
    if (taken([id])) return;
    gesture = { ...start, kind: 'resize', id, ids: new Set([id]), before: { ...items.get(id) }, size: rect(id) };
    return;
  }
  if (!id) {
    if (!e.shiftKey && selected.size) { selected.clear(); render(); }
    gesture = { ...start, kind: 'marquee', keep: new Set(selected) };
    return;
  }
  const was = selected.has(id);
  if (e.shiftKey) { was ? selected.delete(id) : selected.add(id); }
  else if (!was) { selected.clear(); selected.add(id); }
  render();
  if (!selected.has(id)) return;
  const ids = movable(selected);
  if (inUse(ids)) { gesture = { ...start, kind: 'taken', ids }; return; } // says so once it is dragged
  if (!ids.size && items.get(id).mark === 'lock') { gesture = { ...start, kind: 'stuck', id }; return; }
  gesture = { ...start, kind: 'move', id, was, ids, before: new Map([...ids].map((i) => [i, { x: items.get(i).x, y: items.get(i).y }])) };
});

/**
 * What really moves: no arrows or locked items. What a section holds goes with it, locked or
 * not, and pins go along with what they are on.
 */
function movable(ids) {
  const out = new Set([...ids].filter((id) => items.get(id).type !== 'arrow' && items.get(id).mark !== 'lock'));
  for (const i of items.values()) if (canHold(i) && items.get(i.in)?.type === 'section' && out.has(i.in)) out.add(i.id);
  for (const i of items.values()) if (i.type === 'pin' && out.has(i.on)) out.add(i.id);
  return out;
}

function ghost(cls, parent, group) {
  const g = document.createElementNS(SVG, 'g'), p = document.createElementNS(SVG, 'path');
  g.setAttribute('class', group); p.setAttribute('class', cls);
  g.append(p); parent.append(g);
  return p;
}
function under(e, not) {
  const id = document.elementsFromPoint(e.clientX, e.clientY).map((el) => el.closest('[data-id]')?.dataset.id).find(Boolean);
  return id && id !== not && items.get(id)?.type !== 'arrow' ? id : null;
}

board.addEventListener('pointermove', (e) => {
  const prev = pointers.get(e.pointerId);
  if (!prev) return;
  if (gesture?.kind === 'pinch') {
    const other = [...pointers].find(([id]) => id !== e.pointerId)?.[1];
    if (!other) return;
    const now = { x: e.clientX, y: e.clientY }, dist = (a) => Math.hypot(a.x - other.x, a.y - other.y) || 1;
    zoomAt((now.x + other.x) / 2, (now.y + other.y) / 2, dist(now) / dist(prev));
    setView(view.x + (now.x - prev.x) / 2, view.y + (now.y - prev.y) / 2, view.k);
    pointers.set(e.pointerId, now);
    return;
  }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const g = gesture;
  if (!g) return;
  const dsx = e.clientX - g.sx, dsy = e.clientY - g.sy;
  if (!g.moved && Math.hypot(dsx, dsy) < 4) return;
  g.moved = true;
  const p = toWorld(e.clientX, e.clientY), dx = dsx / view.k, dy = dsy / view.k;

  if ((g.kind === 'move' || g.kind === 'resize') && !g.told) { g.told = true; announce(); }
  if (g.kind === 'stuck') { gesture = null; toast('This is locked in. Unlock it to move it.'); }
  else if (g.kind === 'taken') { gesture = null; taken(g.ids); }
  else if (g.kind === 'circle') g.el.setAttribute('d', ellipse(g.p, p));
  else if (g.kind === 'pan') setView(g.vx + dsx, g.vy + dsy, view.k);
  else if (g.kind === 'move') {
    for (const [id, b] of g.before) if (items.has(id)) Object.assign(items.get(id), { x: round(b.x + dx), y: round(b.y + dy) });
    reposition(g.ids);
  } else if (g.kind === 'resize') { Object.assign(items.get(g.id), resized(g, dx, dy)); render(); }
  else if (g.kind === 'draw') {
    for (const c of e.getCoalescedEvents?.() ?? [e]) {
      const q = toWorld(c.clientX, c.clientY), l = g.points.at(-1);
      if (Math.hypot(q.x - l.x, q.y - l.y) * view.k > 2.5) g.points.push(q);
    }
    g.el.setAttribute('d', strokePath(g.points.map((q) => `${round(q.x)},${round(q.y)}`).join(' ')));
  } else if (g.kind === 'arrow') {
    const to = under(e, g.from); // show the real curve once it is over something
    g.el.setAttribute('d', arrowPath(rect(g.from), to ? rect(to) : { ...p, w: 0, h: 0 }).shaft);
  } else if (g.kind === 'marquee' || g.kind === 'frame') {
    const a = { x: Math.min(g.p.x, p.x), y: Math.min(g.p.y, p.y), w: Math.abs(p.x - g.p.x), h: Math.abs(p.y - g.p.y) };
    const m = $('#marquee');
    m.hidden = false;
    Object.assign(m.style, { left: `${a.x * view.k + view.x}px`, top: `${a.y * view.k + view.y}px`, width: `${a.w * view.k}px`, height: `${a.h * view.k}px` });
    if (g.kind === 'frame') return;
    selected.clear();
    for (const id of g.keep) selected.add(id);
    for (const i of items.values()) {
      if (i.type === 'arrow') continue;
      const r = rect(i.id);
      // A section is only taken when all of it is inside, so a selection can start on one.
      const hit = i.type === 'section' ? r.x >= a.x && r.y >= a.y && r.x + r.w <= a.x + a.w && r.y + r.h <= a.y + a.h
        : r.x < a.x + a.w && a.x < r.x + r.w && r.y < a.y + a.h && a.y < r.y + r.h;
      if (hit) selected.add(i.id);
    }
    render();
  }
});
function resized(g, dx, dy) {
  const b = g.before, f = Math.max(.05, (g.size.w + dx) / g.size.w);
  if (b.type === 'comparison') return { w: Math.max(320, Math.round(b.w + dx)), h: Math.max(240, Math.round(b.h + dy)) };
  if (b.type === 'section') { // never smaller than what it holds
    const min = smallest(b, [...items.values()].filter((i) => canHold(i) && i.in === b.id).map(boxOf));
    return { w: Math.max(min.w, Math.round(g.size.w + dx)), h: Math.max(min.h, Math.round(g.size.h + dy)) };
  }
  if (b.type === 'heading') return { size: Math.round(Math.min(600, Math.max(12, (b.size ?? 40) * f))) };
  if (b.type === 'audio') return { w: Math.max(220, Math.round(b.w + dx)) };
  if (b.type === 'image') { const w = Math.max(40, Math.round(b.w * f)); return { w, h: Math.max(1, Math.round(b.h * w / b.w)) }; }
  return { w: Math.max(140, Math.round(b.w + dx)) };
}

/** Around a whole item, a circle means "I like this". Around a detail, it stays as a drawing. */
function circled(a, b) {
  const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2, rx = Math.abs(b.x - a.x) / 2, ry = Math.abs(b.y - a.y) / 2;
  if (rx < 4 || ry < 4) return;
  const hit = [...items.values()].filter((i) => {
    if (!canMark(i)) return false;
    const r = rect(i.id);
    return ((r.x + r.w / 2 - cx) / rx) ** 2 + ((r.y + r.h / 2 - cy) / ry) ** 2 <= 1 && Math.PI * rx * ry > r.w * r.h * .45;
  });
  if (hit.length) return mark(hit.map((i) => i.id), 'like', { toggle: false });
  const points = [...Array(49).keys()].map((n) => `${round(rx - rx * Math.cos(n * Math.PI / 24))},${round(ry - ry * Math.sin(n * Math.PI / 24))}`);
  add({ type: 'draw', x: round(cx - rx), y: round(cy - ry), w: round(rx * 2), h: round(ry * 2), points: points.join(' ') }, { select: false });
}

const canMark = (i) => i && ['image', 'audio', 'note', 'link'].includes(i.type);
/** like, no (crossed out) or lock. Agents see it as new feedback until they have handled it. */
function mark(ids, kind, { toggle = true } = {}) {
  const list = [...ids].map((id) => items.get(id)).filter(canMark);
  if (!list.length) return;
  const off = toggle && list.every((i) => i.mark === kind);
  change(list.map((i) => ({ op: 'patch', id: i.id, set: off ? { mark: null, fresh: null } : { mark: kind, fresh: true } })));
}

function endGesture(e) {
  pointers.delete(e.pointerId);
  const g = gesture;
  if (g?.kind === 'pinch') { if (!pointers.size) gesture = null; return; }
  if (!g) return;
  gesture = null;
  if (g.told) announce();
  board.classList.remove('panning');
  $('#marquee').hidden = true;
  g.el?.parentNode.remove();

  if (g.kind === 'move') {
    if (g.moved) {
      const ops = [];
      for (const [id, b] of g.before) {
        const item = items.get(id);
        if (!item) continue;
        const set = { x: item.x, y: item.y };
        Object.assign(item, b); // so undo knows where it came from
        ops.push({ op: 'patch', id, set });
      }
      change(ops);
    } else if (g.was && !e.shiftKey && selected.size > 1) { selected.clear(); selected.add(g.id); render(); }
  } else if (g.kind === 'resize' && g.moved) {
    const now = items.get(g.id);
    if (now) {
      const set = Object.fromEntries(['w', 'h', 'size'].filter((k) => now[k] !== g.before[k]).map((k) => [k, now[k]]));
      items.set(g.id, g.before);
      const ops = [{ op: 'patch', id: g.id, set }], f = (now.w ?? 1) / (g.before.w ?? 1);
      if (now.type === 'image') for (const pin of items.values()) {
        if (pin.on === g.id) ops.push({ op: 'patch', id: pin.id, set: { x: round(now.x + (pin.x - now.x) * f), y: round(now.y + (pin.y - now.y) * f) } });
      }
      if (Object.keys(set).length) change(ops);
    }
  } else if (g.kind === 'circle') {
    if (g.moved) circled(g.p, toWorld(e.clientX, e.clientY)); else if (g.on) mark([g.on], 'like');
  } else if (g.kind === 'frame') {
    const p = toWorld(e.clientX, e.clientY);
    const a = g.moved ? { x: Math.min(g.p.x, p.x), y: Math.min(g.p.y, p.y), w: Math.max(160, Math.abs(p.x - g.p.x)), h: Math.max(HEAD + 40, Math.abs(p.y - g.p.y)) }
      : { x: g.p.x, y: g.p.y, w: 640, h: 400 };
    setTool('select');
    makeSection(a, [...items.values()].filter((i) => canHold(i) && inside(rect(i.id), a)));
  } else if (g.kind === 'place' && tool === 'pin') {
    const on = g.on && !isLine(items.get(g.on)) ? items.get(g.on).on ?? g.on : undefined;
    setTool('select');
    write({ type: 'pin', text: '', x: g.p.x, y: g.p.y, open: true, ...(on && { on }) });
  } else if (g.kind === 'place') {
    const item = tool === 'note' ? { type: 'note', text: '', x: g.p.x - 14, y: g.p.y - 14, w: 240 } : { type: 'heading', text: '', size: Math.round(Math.min(400, Math.max(40, 32 / view.k))), x: g.p.x, y: g.p.y - 20 };
    setTool('select');
    write(item);
  } else if (g.kind === 'draw' && g.points.length > 1) {
    const xs = g.points.map((p) => p.x), ys = g.points.map((p) => p.y), x = Math.min(...xs), y = Math.min(...ys);
    add({ type: 'draw', x: round(x), y: round(y), w: round(Math.max(...xs) - x), h: round(Math.max(...ys) - y), points: g.points.map((p) => `${round(p.x - x)},${round(p.y - y)}`).join(' ') }, { select: false });
  } else if (g.kind === 'arrow') {
    const to = under(e, g.from);
    const there = to && [...items.values()].find((i) => i.type === 'arrow' && i.from === g.from && i.to === to);
    if (there) { selected.clear(); selected.add(there.id); setTool('select'); render(); toast('These are connected already.'); }
    else if (to) { add({ type: 'arrow', from: g.from, to }, { select: false }); setTool('select'); } else if (g.moved) toast('Arrows connect two things. Let go on top of the second one.');
  }
  release();
  placeActions(); // the buttons hide while something is dragged
}
function cancelGesture() {
  const g = gesture;
  gesture = null;
  if (g?.told) announce();
  $('#marquee').hidden = true;
  board.classList.remove('panning');
  g?.el?.parentNode.remove();
  if (g?.kind === 'move') for (const [id, b] of g.before) items.has(id) && Object.assign(items.get(id), b);
  if (g?.kind === 'resize' && items.has(g.id)) items.set(g.id, g.before);
  render();
}
board.addEventListener('pointerup', endGesture);
board.addEventListener('pointercancel', (e) => { pointers.delete(e.pointerId); cancelGesture(); });

board.addEventListener('dblclick', (e) => {
  if (tool !== 'select') return;
  // Pointer capture makes the board the event's target, so look under the cursor.
  const target = document.elementFromPoint(e.clientX, e.clientY);
  if (target?.closest('button, .seek, .review')) return; // a quick second click on play or the waveform
  const id = idAt({ target });
  if (!id) { const p = toWorld(e.clientX, e.clientY); return write({ type: 'note', text: '', x: p.x - 14, y: p.y - 14, w: 240 }); }
  if (items.get(id).mark === 'lock') return toast('This is locked in. Unlock it to edit it.');
  if (taken([id])) return;
  if (editing !== id && !isLine(items.get(id))) edit(id);
});

// ---------------------------------------------------------------- adding and editing

function add(fields, { select = true } = {}) {
  const item = { id: newId(), z: Date.now(), createdAt: Date.now(), by: me, ...fields };
  if ('x' in item) { item.x = round(item.x); item.y = round(item.y); }
  if (select) { selected.clear(); selected.add(item.id); }
  change([{ op: 'put', item }]);
  return item.id;
}
/** A section around `box`, holding `list`. When it is wrapped around things, it makes room from `from`. */
function makeSection(box, list, from) {
  const id = newId();
  const item = { id, type: 'section', text: '', by: me, z: Date.now(), createdAt: Date.now(), x: round(box.x), y: round(box.y), w: Math.round(box.w), h: Math.round(box.h) };
  selected.clear(); selected.add(id);
  change([{ op: 'put', item }, ...list.map((i) => ({ op: 'patch', id: i.id, set: { in: id } }))], { from: from && new Map([[id, from]]) });
  edit(id);
}
let startedFrom = ''; // the text as it was when editing began
let draft = null; // a new note isn't saved until something is written in it
let draftArrow = null; // and the arrow to it, for a reply
let draftRoom = null; // and the section it is in, grown to hold it: { id, was, now }
function write(fields, from) {
  stopEditing();
  const item = { id: newId(), z: Date.now(), createdAt: Date.now(), by: me, ...fields, x: round(fields.x), y: round(fields.y) };
  draft = item.id;
  items.set(item.id, item);
  if (from) {
    draftArrow = { id: newId(), type: 'arrow', from, to: item.id, z: Date.now(), createdAt: Date.now(), by: me };
    items.set(draftArrow.id, draftArrow);
  }
  const home = items.get(item.in);
  if (home) {
    const b = boxOf(item), was = { w: home.w, h: home.h };
    const now = { w: Math.max(home.w, Math.ceil(b.x + b.w + PAD - home.x)), h: Math.max(home.h, Math.ceil(b.y + b.h + PAD - home.y)) };
    if (now.w !== was.w || now.h !== was.h) { draftRoom = { id: home.id, was, now }; Object.assign(home, now); }
  }
  selected.clear(); selected.add(item.id);
  render();
  edit(item.id);
}
/** A new note beside `id`, joined to it by an arrow, ready to write in. Nothing is saved until it has words. */
function reply(id) {
  const to = items.get(id);
  if (!canReply(to)) return;
  stopEditing();
  const size = { w: 240, h: 100 };
  const near = (to.type === 'pin' && items.get(to.on)) || to; // a comment is answered beside what it is on
  const all = [...items.values()].filter((i) => i.type !== 'draw');
  const measure = (i) => (i.type === 'pin' ? { x: i.x, y: i.y, w: 32, h: 40 } : boxOf(i));
  // The arrow comes from what it answers; for a comment, from what the comment is on.
  write({ type: 'note', text: '', ...replySpot(all, size, near, measure), w: size.w, re: id }, near.type === 'pin' ? undefined : near.id);
  // Pan just enough to show the draft, keeping the original in sight when possible.
  const b = rect(draft), x = view.x + b.x * view.k, y = view.y + b.y * view.k;
  const dx = Math.max(20, Math.min(x, innerWidth - 20 - b.w * view.k)) - x;
  const dy = Math.max(70, Math.min(y, innerHeight - 90 - b.h * view.k)) - y;
  if (dx || dy) setView(view.x + dx, view.y + dy, view.k);
}
const canReply = (i) => !!i && !isLine(i) && i.type !== 'section' && i.type !== 'draw';
function edit(id) {
  stopEditing();
  editing = id;
  selected.clear(); selected.add(id);
  const words = els.get(id).querySelector('.words');
  if (items.get(id).type === 'note') els.get(id).querySelector('.foot').append(mic);
  words.textContent = startedFrom = items.get(id).text ?? '';
  try { words.contentEditable = 'plaintext-only'; } catch { words.contentEditable = 'true'; }
  render();
  words.focus({ preventScroll: true }); // the view moves itself; a scrolled board would be out of step with it
  getSelection().selectAllChildren(words);
  getSelection().collapseToEnd();
  announce();
}
function stopEditing() {
  if (!editing) return;
  endDictation();
  const id = editing, item = items.get(id), words = els.get(id)?.querySelector('.words');
  editing = null;
  mic.remove();
  announce();
  if (!words || !item) return;
  words.contentEditable = 'false';
  words.blur();
  const text = words.innerText.replace(/\n$/, '').trimEnd();
  learnEdits(text);
  const isDraft = draft === id, arrow = isDraft && draftArrow, room = isDraft && draftRoom;
  draft = draftArrow = draftRoom = null;
  if (isDraft) {
    items.delete(id);
    if (arrow) items.delete(arrow.id);
    const home = room && items.get(room.id);
    if (home) Object.assign(home, room.was); // grown for real below, so it can be undone and makes room
    // What it answered could have gone while it was being written.
    const answers = arrow && items.has(arrow.from);
    if (text) {
      return void change([
        ...(home ? [{ op: 'patch', id: home.id, set: room.now }] : []),
        { op: 'put', item: { ...item, text, ...(!answers && { re: undefined }) } },
        ...(answers ? [{ op: 'put', item: arrow }] : []),
      ]);
    }
    selected.delete(id);
  } else if (!text && (item.type === 'note' || item.type === 'heading' || item.type === 'pin')) return void remove([id]);
  else if (text !== (item.text ?? '')) {
    // Someone deleted it while it was being rewritten: the words win.
    if (held.get(id) === null) { held.delete(id); return void change([{ op: 'put', item: { ...strip(item), text } }]); }
    return void change([{ op: 'patch', id, set: { text: text || null }, was: startedFrom }]);
  }
  render();
  release();
}
// The view is moved with pan and zoom alone. The browser scrolls the board to show what gets focus,
// such as a note or a button off screen, which would shift everything under the pointer: undo that.
board.addEventListener('scroll', () => { board.scrollTop = 0; board.scrollLeft = 0; });
world.addEventListener('input', () => { measure(); for (const i of items.values()) if (isLine(i)) paintLine(els.get(i.id), i); });
world.addEventListener('focusout', (e) => {
  if (!editing || !document.hasFocus() || e.target.closest('[data-id]')?.dataset.id !== editing) return;
  if (e.relatedTarget === mic) return;
  if (e.relatedTarget !== els.get(editing)?.querySelector('.words')) stopEditing();
});
addEventListener('pagehide', stopEditing);

// ---------------------------------------------------------------- dictation

const mic = tag('button', 'dictate');
mic.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0014 0v-2M12 19v3M9 22h6"/></svg>';
const micLabel = tag('span', '', mic);
const interim = tag('div', 'interim');
micLabel.textContent = 'Dictate';
micLabel.setAttribute('aria-live', 'polite');
const micHint = 'Dictate on this device (up to 2 minutes).';
mic.title = micHint;
mic.setAttribute('aria-label', 'Dictate');
let speech = null;
let lastDictation = null, corrected = [];
function learnEdits(text) {
  if (!lastDictation) return;
  const { before, phrase } = lastDictation;
  lastDictation = null;
  if (text === before) return;
  const names = corrections(before, text, phrase);
  corrected = [...new Set([...names, ...corrected])].slice(0, 24);
}
mic.onpointerdown = (e) => e.preventDefault(); // keep the caret in the note

function endDictation() {
  if (!speech) return;
  const session = speech;
  speech = null; // ignore late results, even if the same note is reopened
  session.controller.abort();
  interim.remove();
  mic.classList.remove('listening');
  micLabel.textContent = 'Dictate';
  mic.title = micHint;
  mic.setAttribute('aria-label', 'Dictate');
}
document.addEventListener('visibilitychange', () => { if (document.hidden && speech?.capturing) endDictation(); });

function insertSpeech(words, text) {
  text = text.trim();
  if (!text) return;
  const selection = getSelection();
  if (!selection.rangeCount || !words.contains(selection.getRangeAt(0).commonAncestorContainer)) {
    selection.selectAllChildren(words);
    selection.collapseToEnd();
  }
  const range = selection.getRangeAt(0);
  const before = document.createRange(), after = document.createRange();
  before.selectNodeContents(words);
  before.setEnd(range.startContainer, range.startOffset);
  after.selectNodeContents(words);
  after.setStart(range.endContainer, range.endOffset);
  if (/\S$/.test(before.toString()) && !/^[.,!?;:]/.test(text)) text = ' ' + text;
  if (/^[\p{L}\p{N}]/u.test(after.toString())) text += ' ';
  // Use the editor's undo history where supported. Never interpret speech as markup.
  if (document.activeElement === words && document.execCommand?.('insertText', false, text)) return;
  range.deleteContents();
  const node = document.createTextNode(text);
  range.insertNode(node);
  selection.collapse(node, text.length);
  words.dispatchEvent(new Event('input', { bubbles: true }));
}

function dictationHint({ platform, userAgent, maxTouchPoints }) {
  // iPadOS can report MacIntel in desktop browsing mode.
  if (/iPhone|iPad|iPod|Android/.test(userAgent) || (/^Mac/.test(platform) && maxTouchPoints > 1)) {
    return ' Try the microphone on your on-screen keyboard.';
  }
  if (/^Mac/.test(platform)) return ' Try your Mac’s Dictation shortcut or Edit → Start Dictation.';
  if (/^Win/.test(platform)) return ' Try Windows voice typing with Win + H.';
  return ' Try your device’s voice typing feature, if available.';
}

mic.onclick = async () => {
  const words = els.get(editing)?.querySelector('.words');
  if (!words) return;
  words.focus({ preventScroll: true });
  if (speech) {
    if (speech.stop) speech.stop();
    else endDictation();
    return;
  }
  const fallback = dictationHint(navigator);
  if (!window.isSecureContext) return toast('Dictation requires HTTPS or localhost.' + fallback);
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode || !window.AudioContext || !window.Worker || !window.WebAssembly) {
    return toast('This browser can’t run local dictation.' + fallback);
  }
  if (!recall('whisper-v2')) {
    if (!confirm('Download on-device dictation (about 104 MB)? The microphone will start when ready. Audio stays in this browser. Only the text is saved.')) return;
    remember('whisper-v2', 'yes');
  }
  const controller = new AbortController();
  const session = speech = { controller, signal: controller.signal, capturing: true };
  const labels = { loading: 'Loading dictation…', starting: 'Starting microphone…', listening: 'Listening · Stop', decoding: 'Transcribing…' };
  function status(phase) {
    session.phase = phase;
    session.capturing = phase !== 'decoding';
    mic.classList.add('listening');
    micLabel.textContent = labels[phase];
    mic.title = session.stop ? 'Stop dictation' : 'Cancel dictation';
    mic.setAttribute('aria-label', mic.title);
  }
  status('loading');
  try {
    learnEdits(words.innerText);
    session.vocabulary = vocabularyHint(boardName, items, { ...items.get(editing), text: words.innerText }, corrected);
    const heard = await dictate(session, status, text => {
      if (speech !== session) return;
      interim.textContent = text;
      if (text) words.after(interim);
      else interim.remove();
      measure();
    }, text => {
      if (speech !== session) return;
      const previous = lastDictation?.phrase ?? '';
      learnEdits(words.innerText);
      insertSpeech(words, text);
      lastDictation = { before: words.innerText, phrase: (previous + ' ' + text).slice(-4000) };
    });
    if (speech === session && !heard) toast('No speech detected. Try dictating again.');
  } catch (error) {
    if (speech !== session) return;
    const failure = session.phase === 'loading' ? 'Could not load dictation. Check the hypercanvas server and connection.'
      : session.phase === 'decoding' ? 'Couldn’t transcribe this audio.'
      : error.name === 'NotAllowedError' ? 'Allow microphone access for this site to dictate.'
      : 'Couldn’t capture audio.';
    toast(failure + fallback);
  } finally {
    if (speech === session) endDictation();
  }
};

/** What a deleted section held stays on the board. */
function remove(ids) {
  const gone = new Set([...ids].filter((id) => items.get(id)?.mark !== 'lock' && !others.has(id)));
  if ([...ids].some((id) => others.has(id))) taken(ids);
  else if (gone.size < [...ids].length) toast('Locked items were kept. Unlock them to delete them.');
  for (const i of items.values()) if (gone.has(i.from) || gone.has(i.to) || gone.has(i.on)) gone.add(i.id);
  const freed = [...items.values()].filter((i) => gone.has(i.in) && !gone.has(i.id));
  change([...[...gone].map((id) => ({ op: 'del', id })), ...freed.map((i) => ({ op: 'patch', id: i.id, set: { in: null } }))]);
}

async function addFiles(files, at) {
  let x = at.x, n = 0;
  selected.clear();
  for (const file of files) {
    if (!/^(image|video|audio)\//.test(file.type)) { toast(`${file.name} isn't an image, video or sound.`); continue; }
    if (file.size > 25 * 1048576) { toast(`${file.name} is over the 25 MB limit.`); continue; }
    try {
      const { asset, type, w, h = 92 } = await api('assets', file, 'application/octet-stream');
      const title = type === 'audio' ? { text: file.name.replace(/\.[^.]+$/, '').slice(0, 200) } : {};
      const id = add({ type, asset, w, ...(type === 'image' && { h }), ...title, x: n ? x : x - w / 2, y: at.y - (files.length > 1 ? 0 : h / 2) }, { select: false });
      selected.add(id);
      x = items.get(id).x + w + 24;
      n++;
    } catch (err) { toast(err.refused ? `${file.name}: ${err.message}` : 'No connection. Try adding it again in a moment.'); }
  }
  render();
}
const isUrl = (t) => /^https?:\/\/\S+$/i.test(t);
function addText(text, at) {
  if (isUrl(text)) add({ type: 'link', url: text, w: 280, x: at.x - 140, y: at.y - 36 });
  else add({ type: 'note', text, w: text.length > 280 ? 340 : 240, x: at.x - 120, y: at.y - 40 });
}

let mouse = null;
addEventListener('pointermove', (e) => { mouse = { x: e.clientX, y: e.clientY }; });
const cursor = () => (mouse ? toWorld(mouse.x, mouse.y) : middle());
const typing = () => editing || /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName);

addEventListener('copy', (e) => {
  if ($('#comparison').open) return;
  if (typing() || !selected.size) return;
  e.preventDefault();
  const list = copySet();
  e.clipboardData.setData('text/plain', list.map((i) => i.text || i.url || '').filter(Boolean).join('\n\n'));
  e.clipboardData.setData('application/x-hypercanvas', JSON.stringify(list));
});
function copySet() {
  const ids = new Set(selected);
  for (const i of items.values()) if (canHold(i) && ids.has(i.in)) ids.add(i.id); // a section comes with what it holds
  const list = [...ids].map((id) => items.get(id)).filter((i) => i.type !== 'pin'); // comments belong to the original
  for (const i of items.values()) if (i.type === 'arrow' && !ids.has(i.id) && ids.has(i.from) && ids.has(i.to)) list.push(i);
  return list.map(strip);
}
function duplicate(list, at) {
  if (list.some(i => i.type === 'comparison')) return toast('Create a new comparison to start a separate vote.');
  const ids = new Map(list.map((i) => [i.id, newId()]));
  const solid = list.filter((i) => 'x' in i);
  if (!solid.length) return;
  const x = Math.min(...solid.map((i) => i.x)), y = Math.min(...solid.map((i) => i.y));
  const dx = at ? at.x - x : 30, dy = at ? at.y - y : 30;
  const ops = list.filter((i) => i.type !== 'arrow' || (ids.has(i.from) && ids.has(i.to))).map((i, n) => ({ op: 'put', item: {
    ...i, id: ids.get(i.id), z: Date.now() + n, createdAt: Date.now(),
    open: undefined, fresh: undefined, mark: undefined, // feedback belongs to the original
    ...(ids.has(i.in) && { in: ids.get(i.in) }),
    ...('x' in i ? { x: round(i.x + dx), y: round(i.y + dy) } : { from: ids.get(i.from), to: ids.get(i.to) }),
  } }));
  selected.clear();
  for (const id of ids.values()) selected.add(id);
  change(ops);
}
addEventListener('paste', (e) => {
  if ($('#comparison').open) return;
  if (typing()) return;
  const data = e.clipboardData, own = data.getData('application/x-hypercanvas') || data.getData('application/x-tackboard');
  e.preventDefault();
  if (own) { try { return duplicate(JSON.parse(own), cursor()); } catch { /* not ours after all */ } }
  if (data.files.length) return addFiles([...data.files], cursor());
  const text = data.getData('text/plain').trim();
  if (text) addText(text, cursor());
});
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault();
  if ($('#comparison').open) return;
  const at = toWorld(e.clientX, e.clientY);
  if (e.dataTransfer.files.length) return addFiles([...e.dataTransfer.files], at);
  const text = (e.dataTransfer.getData('text/uri-list').split(/\r?\n/).find((l) => l && l[0] !== '#') || e.dataTransfer.getData('text/plain')).trim();
  if (text) addText(text, at);
});

// ---------------------------------------------------------------- keyboard

addEventListener('keydown', (e) => {
  if ($('#connection').open || $('#comparison').open || e.target.closest?.('.review')) return;
  if ($('#notifications').matches(':popover-open')) return;
  const cmd = mac ? e.metaKey : e.ctrlKey, key = e.key.toLowerCase();
  if (cmd && key === 'f' && !e.shiftKey && !e.altKey) { e.preventDefault(); stopEditing(); return openSearch(); }
  if (editing) { if (e.key === 'Escape' || (cmd && e.key === 'Enter')) { e.preventDefault(); stopEditing(); board.focus(); } return; }
  if (typing()) return;
  if (cmd) {
    if (key === 'z') { e.preventDefault(); e.shiftKey ? step(redoStack, undoStack) : step(undoStack, redoStack); }
    else if (key === 'y') { e.preventDefault(); step(redoStack, undoStack); }
    else if (key === 'a') { e.preventDefault(); selected.clear(); for (const i of items.values()) selected.add(i.id); render(); }
    else if (key === 'd') { e.preventDefault(); if (selected.size) duplicate(copySet()); }
    else if (key === '=' || key === '+') { e.preventDefault(); zoomAt(innerWidth / 2, innerHeight / 2, 1.25); }
    else if (key === '-') { e.preventDefault(); zoomAt(innerWidth / 2, innerHeight / 2, .8); }
    else if (key === '0') { e.preventDefault(); zoomAt(innerWidth / 2, innerHeight / 2, 1 / view.k); }
    return;
  }
  if (e.altKey) return;
  if (e.code === 'Digit1' && e.shiftKey) return fit();
  if (e.code === 'Digit2' && e.shiftKey && selected.size) return fit(selected);
  if (e.target.closest?.('button')) { if (e.key === ' ' || e.key === 'Enter') return; }
  if (e.key === ' ') { e.preventDefault(); space = true; board.classList.add('space'); return; }
  if (e.key === 'Escape') { if (gesture) cancelGesture(); else { selected.clear(); setTool('select'); render(); } return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); if (selected.size) remove(selected); return; }
  if (e.key === 'Enter' && selected.size === 1) { const [id] = selected; if (!isLine(items.get(id)) && items.get(id).mark !== 'lock' && !taken([id])) { e.preventDefault(); edit(id); } return; }
  const nudge = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (nudge && selected.size) {
    e.preventDefault();
    const by = e.shiftKey ? 20 : 2;
    if (taken(movable(selected))) return;
    return void change([...movable(selected)].map((id) => items.get(id)).map((i) => ({ op: 'patch', id: i.id, set: { x: round(i.x + nudge[0] * by), y: round(i.y + nudge[1] * by) } })));
  }
  if (key === 'r' && !e.shiftKey && selected.size === 1) { e.preventDefault(); return reply([...selected][0]); }
  const kind = !e.shiftKey && { l: 'like', x: 'no', k: 'lock' }[key];
  if (kind && selected.size) { e.preventDefault(); return mark(selected, kind); }
  const t = !e.shiftKey && TOOLS.find(([, , k]) => k.toLowerCase() === key);
  if (t) { e.preventDefault(); setTool(t[0]); }
});
addEventListener('keyup', (e) => { if (e.key === ' ') { space = false; board.classList.remove('space'); } });
addEventListener('blur', () => { space = false; board.classList.remove('space'); });

// ---------------------------------------------------------------- buttons over the selection

const actions = $('#actions');
let actionsFor = '';
function renderActions() {
  const list = [...selected].map((id) => items.get(id)).filter(Boolean);
  const one = list.length === 1 ? list[0] : null;
  const buttons = []; // [label, what it does, shortcut]
  if (one?.type === 'pin') list.length = 0; // a pin has its own buttons
  const marks = list.filter(canMark);
  if (marks.length) for (const [kind, on, off, key] of [['like', 'Like', 'Unlike', 'L'], ['no', 'Cross out', 'Restore', 'X'], ['lock', 'Lock in', 'Unlock', 'K']]) {
    buttons.push([marks.every((i) => i.mark === kind) ? off : on, () => mark(marks.map((i) => i.id), kind), key]);
  }
  if (canReply(one)) buttons.push(['Reply', () => reply(one.id), 'R']);
  if (one?.type === 'note' && !one.agent) buttons.push([one.open ? 'Stop asking' : 'Ask an agent', () => change([{ op: 'patch', id: one.id, set: { open: one.open ? null : true } }])]);
  if (one?.type === 'link') buttons.push(['Open link', () => open(one.url, '_blank', 'noopener')]);
  const loose = list.filter(canHold);
  const choices = list.filter(i => ['note', 'heading', 'image', 'audio', 'link'].includes(i.type));
  if (choices.length > 1) buttons.push(['Compare', async () => {
    for (let n = 0; queue.length && n < 100; n++) await new Promise(r => setTimeout(r, 50));
    if (queue.length) return toast('Waiting for your changes to save. Try again in a moment.');
    compare.setup(choices.map(i => i.id));
  }]);
  if (loose.length > 1) buttons.push(['Make a section', () => {
    const b = bounds(loose.map((i) => i.id));
    makeSection({ x: b.x - PAD, y: b.y - HEAD, w: b.w + PAD * 2, h: b.h + HEAD + PAD }, loose, b);
  }]);
  if (one?.type === 'section' && [...items.values()].some((i) => i.in === one.id)) buttons.push(['Tidy', () => {
    if (taken([...items.values()].filter((i) => i.in === one.id).map((i) => i.id))) return;
    const moves = tidied(items.values(), one, boxOf);
    if (moves.size) change([...moves].map(([id, set]) => ({ op: 'patch', id, set })));
    else toast('Already tidy.');
  }]);
  if (one?.type === 'arrow') buttons.push([one.straight ? 'Make curved' : 'Make straight', () => change([{ op: 'patch', id: one.id, set: { straight: one.straight ? null : true } }])]);
  if (one && !isLine(one)) buttons.push(['Bring to front', () => change([{ op: 'patch', id: one.id, set: { z: Date.now() } }])]);
  if (one) buttons.push(['Copy ID', () => copy(one.id, `Copied ${one.id}. Give it to an agent to point at this.`)]);
  if (list.some((i) => !isLine(i))) buttons.push(['Settle', () => settleThread(selected)]);
  if (list.length) buttons.push(['Delete', () => remove(selected)]);
  const shown = editing || !list.length ? '' : `${list.map((i) => i.id)}|${buttons.map((b) => b[0])}`;
  if (shown !== actionsFor) {
    actionsFor = shown;
    actions.replaceChildren(...buttons.map(([label, , shortcut]) => {
      const b = tag('button');
      b.textContent = label;
      if (shortcut) b.title = `${label} (${shortcut})`;
      return b;
    }));
  }
  buttons.forEach(([, run], i) => { if (actions.children[i]) actions.children[i].onclick = run; });
  placeActions();
}
function placeActions() {
  const moving = gesture?.moved && gesture.kind !== 'pan';
  actions.hidden = !actionsFor || moving;
  if (actions.hidden) return;
  let b = bounds(selected);
  if (!b) { // only an arrow is selected
    const r = els.get([...selected][0])?.getBoundingClientRect();
    if (!r) return;
    b = { ...toWorld(r.x, r.y), w: r.width / view.k, h: r.height / view.k };
  }
  const half = actions.offsetWidth / 2 + 8, high = actions.offsetHeight;
  actions.style.left = `${Math.max(half, Math.min(innerWidth - half, (b.x + b.w / 2) * view.k + view.x))}px`;
  // Above the selection, or below it, but never on it, where it would catch the clicks meant for
  // it. Clear of the bars at the top and the tools at the bottom when there is room for that.
  const above = b.y * view.k + view.y - 12 - high, below = (b.y + b.h) * view.k + view.y + 12;
  const top = [[above, 58], [below, 8, innerHeight - 70], [above, 8], [below, 8, innerHeight - 8]]
    .find(([y, min, max = Infinity]) => y >= min && y + high <= max)?.[0] ?? 58; // taller than the window: over its top
  actions.style.top = `${top + high}px`; // it hangs from its bottom edge
}

// ---------------------------------------------------------------- status

let toastTimer;
function toast(text) {
  $('#toast').textContent = text;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 5000);
}
function setConnected(on) {
  $('#trouble').hidden = on;
  $('#trouble').textContent = queue.length ? 'No connection. Keep this tab open, your changes will be sent.' : 'No connection. Trying again…';
}
addEventListener('beforeunload', (e) => { stopEditing(); if (queue.length) e.preventDefault(); });

async function copy(text, message) {
  try { await navigator.clipboard.writeText(text); toast(message); } catch { prompt('Copy this:', text); }
}
const link = location.origin + base;
const local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
$('#copy-link').onclick = () => copy(link, local ? 'Copied. This link only works on this computer until hypercanvas is hosted.' : 'Copied. Anyone with this link can edit the board.');
// Agents that came: working (a request in the last two minutes), watching (a watch is open), or gone.
const agentLink = $('#agent-link'), AGENT_BUSY = 120_000;
let agentsHere = []; // { name, at, watching }, `at` in this browser's clock
const listed = (names) => (names.length < 2 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
function showAgents() {
  if (connectedAgent?.show()) return;
  const who = (a) => (a.name === 'Agent' ? 'An agent' : a.name), now = Date.now();
  const watching = agentsHere.filter((a) => a.watching).map(who);
  const working = agentsHere.filter((a) => !a.watching && now - a.at < AGENT_BUSY).map(who);
  const last = agentsHere.toSorted((a, b) => b.at - a.at)[0];
  const parts = [[working, 'working'], [watching, 'watching']].filter(([names]) => names.length)
    .map(([names, doing]) => `${listed(names)} ${names.length > 1 ? 'are' : 'is'} ${doing}`);
  const text = parts.length ? parts.join(', ') : last ? `${who(last)} was here ${ago(last.at)}` : 'Connect an agent';
  const state = working.length ? 'working' : watching.length ? 'watching' : last ? 'idle' : '';
  agentLink.className = state;
  agentLink.querySelector('.dot').hidden = !working.length && !watching.length;
  agentLink.querySelector('.what').textContent = text;
  agentLink.setAttribute('aria-label', `${text}. Manage agent connection`);
}
setInterval(showAgents, 15_000); // "working" runs out, "was here" moves on
const connectedAgent = connection(agentLink, base, recall, showAgents, () => copy(
  `Use our shared board. Read ${link}/agent with curl and follow what it says, then respond to what's in the inbox.`,
  'Copied. Paste it into your coding agent.'));

// Pausing belongs to the board. Every open page sees the same deadline and batch.
const notifyButton = $('#notify-open'), notifyMenu = $('#notifications');
function showNotifications({ until, pending, ready }) {
  const paused = !!until;
  const title = paused ? 'Agent notifications paused' : 'Pause agent notifications';
  const time = until > 0 ? new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  const when = time ? `Until ${time}.` : 'Until you resume.';
  notifyButton.classList.toggle('paused', paused);
  notifyButton.title = paused ? `Resume agent notifications or send feedback now. ${time ? 'Paused until ' + time + '.' : 'Paused until you resume.'}` : title;
  notifyButton.setAttribute('aria-label', notifyButton.title);
  $('#notify-title').textContent = title;
  $('#pause-choices').hidden = paused;
  $('#resume-choices').hidden = !paused;
  notifyMenu.querySelector('[data-action=send]').disabled = !pending || !ready;
  const batch = !pending ? 'No new feedback waiting.' : ready ? 'Send the current batch and stay paused, or resume to send it automatically.'
    : 'Feedback is waiting. An inbox watch or a local listener is needed to send it.';
  notifyMenu.querySelector('p').textContent = paused ? `${when} ${batch}`
    : 'Pause automatic alerts for this board. Feedback still collects and agents can read the inbox.';
}
notifyMenu.onclick = async (event) => {
  const action = event.target.dataset.action;
  if (!action || notifyMenu.inert) return;
  notifyMenu.inert = true;
  try {
    if (action === 'send' || action === 'resume') {
      for (let n = 0; queue.length && n < 100; n++) await new Promise((r) => setTimeout(r, 50));
      if (queue.length) return toast('Waiting for your changes to save. Try again in a moment.');
    }
    const state = await api('notifications', JSON.stringify({ action }));
    showNotifications(state);
    notifyMenu.hidePopover();
    if (state.waiting) toast('The chat is open elsewhere. Feedback is still waiting.');
    else if (state.failed) toast('The listener did not confirm delivery. Feedback is still in the inbox.');
    else if (action === 'send') toast(state.sent ? 'Feedback sent. Notifications remain paused.' : 'No feedback sent.');
    else toast(state.until ? 'Agent notifications paused.' : 'Agent notifications resumed.');
  } catch (err) {
    if (err.status === 404 && err.message === 'not found') {
      notifyMenu.querySelector('p').textContent = 'Restart the hypercanvas server or its connector, then reload this page to use notification controls.';
    } else toast(`Could not update agent notifications. ${err.message}`);
  }
  finally { notifyMenu.inert = false; }
};

// A name is optional, and stays in this browser.
const myName = $('#my-name'), myNameInput = $('#my-name-input');
const showMe = () => { myName.textContent = me || 'Add your name'; };
myName.onclick = () => { stopEditing(); myNameInput.value = me; myName.hidden = true; myNameInput.hidden = false; myNameInput.focus(); myNameInput.select(); };
function closeMyName(save) {
  if (myNameInput.hidden) return;
  if (save) { me = myNameInput.value.replace(/\s+/g, ' ').trim(); remember('name', me); }
  myNameInput.hidden = true; myName.hidden = false;
  showMe();
}
myNameInput.onblur = () => closeMyName(true);
myNameInput.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') { closeMyName(e.key === 'Enter'); board.focus(); } };
showMe();

// The home page lists these, because a lost link is a lost board.
function rememberBoard() {
  let list = [];
  try { list = JSON.parse(recall('boards')) ?? []; } catch { /* start over */ }
  remember('boards', JSON.stringify([{ path: base, name: boardName }, ...list.filter((b) => b.path !== base)].slice(0, 100)));
}

// ---------------------------------------------------------------- search

function openSearch() {
  searchBox.hidden = false;
  searchInput.focus();
  searchInput.select();
  if (searchInput.value) search(searchInput.value);
}
function closeSearch() {
  searchBox.hidden = true;
  found = []; foundAt = -1; foundIds = new Set();
  render(); // what was shown stays selected, ready to edit or move
  board.focus();
}
/** Finds `query`. Shows the first match, unless `keep`: then the board changed, and the one shown stays. */
function search(query, { keep = false } = {}) {
  const shown = found[foundAt]?.id;
  found = find(items.values(), query);
  foundIds = new Set(found.map((i) => i.id));
  foundAt = keep ? found.findIndex((i) => i.id === shown) : (found.length ? 0 : -1);
  searchCount.textContent = !query.trim() ? '' : !found.length ? 'No matches' : foundAt < 0 ? `${found.length} found` : `${foundAt + 1} of ${found.length}`;
  for (const b of searchBox.querySelectorAll('[data-step]')) b.disabled = !found.length || (found.length === 1 && foundAt === 0);
  if (keep) return;
  if (foundAt >= 0) showFound(); else render();
}
function stepFound(by) {
  if (!found.length) return;
  foundAt = (Math.max(foundAt, by > 0 ? -1 : 0) + by + found.length) % found.length;
  searchCount.textContent = `${foundAt + 1} of ${found.length}`;
  showFound();
}
function showFound() {
  const item = found[foundAt];
  selected.clear(); selected.add(item.id);
  render();
  goTo(item.id);
}
/** Brings `id` into view, unless it is in view already. */
function goTo(id) {
  const r = rect(id), w = Math.max(r.w, 1), h = Math.max(r.h, 1);
  const sx = r.x * view.k + view.x, sy = r.y * view.k + view.y;
  if (view.k >= .5 && sx >= 20 && sy >= 110 && sx + w * view.k <= innerWidth - 20 && sy + h * view.k <= innerHeight - 90) return;
  autoFit = false;
  const k = Math.min(Math.max(.7, Math.min(1.5, view.k)), (innerWidth - 120) / w, (innerHeight - 230) / h);
  setView(innerWidth / 2 - (r.x + w / 2) * k, innerHeight / 2 + 20 - (r.y + h / 2) * k, k);
}
searchInput.oninput = () => search(searchInput.value);
searchInput.onkeydown = (e) => {
  e.stopPropagation(); // typing here is not a shortcut on the board
  const cmd = mac ? e.metaKey : e.ctrlKey;
  if (e.key === 'Enter') { e.preventDefault(); stepFound(e.shiftKey ? -1 : 1); }
  else if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
  else if (cmd && e.key.toLowerCase() === 'f') { e.preventDefault(); searchInput.select(); }
};
for (const b of searchBox.querySelectorAll('[data-step]')) b.onclick = () => { stepFound(+b.dataset.step); searchInput.focus(); };
searchBox.querySelector('.close').onclick = closeSearch;
$('#search-open').onclick = openSearch;
$('#search-open').title = `Find on this board (${mac ? '⌘' : 'Ctrl+'}F)`;

// ---------------------------------------------------------------- history

const historyBox = $('#history'), historyList = $('#history .list');
let historyTab = 'changes', historyData = null;

/** Puts what is selected away from the board, with what belongs with it. It can come back from History. */
async function settleThread(ids) {
  ids = [...ids].filter((id) => items.has(id));
  if (!ids.length || taken(ids)) return;
  stopEditing();
  for (let n = 0; queue.length && n < 100; n++) await new Promise((r) => setTimeout(r, 50)); // what we changed is saved first
  try {
    await api('settle', JSON.stringify({ ids, by: me }));
    selected.clear();
    render();
    toast('Settled. It is in History, where you can read it and bring it back.');
  } catch (err) { toast(`That wasn't settled: ${err.message}.`); }
}

async function openHistory() {
  historyBox.hidden = false;
  historyBox.querySelector(`[data-tab=${historyTab}]`).focus();
  await loadHistory();
}
async function loadHistory() {
  if (historyBox.hidden) return;
  try { historyData = await (await fetch(`${base}/history`, { cache: 'no-store' })).json(); } catch { return; }
  drawHistory();
}
const ago = (at) => {
  const m = Math.round((Date.now() - at) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 60 * 24 ? `${Math.round(m / 60)} h ago` : new Date(at).toLocaleDateString();
};
function drawHistory() {
  for (const b of historyBox.querySelectorAll('[role=tab]')) b.setAttribute('aria-selected', b.dataset.tab === historyTab);
  if (!historyData) return;
  const scroll = historyList.scrollTop, open = new Set([...historyList.querySelectorAll('details[open]')].map((d) => d.dataset.id));
  historyList.replaceChildren();
  const none = (text) => { tag('p', 'none', historyList).textContent = text; };
  if (historyTab === 'changes') {
    if (!historyData.changes.length) none('Nothing yet. What agents change on this board shows up here, and you can undo it.');
    for (const c of historyData.changes) {
      const row = tag('div', `entry${c.undone ? ' undone' : ''}`, historyList);
      const what = tag('button', 'what', row);
      what.title = 'Show it on the board';
      tag('b', '', what).textContent = c.who;
      tag('span', 'act', what).textContent = ` ${c.what}`;
      tag('small', '', what).textContent = c.undone ? `${ago(c.at)} · undone` : ago(c.at);
      what.onclick = () => showOnBoard(c.ids);
      const b = tag('button', 'do', row);
      b.textContent = c.undone ? 'Redo' : 'Undo';
      b.onclick = () => revert(c, b);
    }
  } else {
    if (!historyData.settled.length) none('Nothing settled yet. Select a finished thread and press Settle to put it away here, instead of deleting it.');
    for (const t of historyData.settled) {
      const row = tag('details', '', historyList), sum = tag('summary', '', row), what = tag('span', 'what', sum);
      row.dataset.id = t.id;
      row.open = open.has(t.id);
      what.append(t.title);
      const count = t.items.filter((i) => !isLine(i)).length;
      tag('small', '', what).textContent = [t.by, ago(t.at), `${count} ${count === 1 ? 'thing' : 'things'}`].filter(Boolean).join(' · ');
      const b = tag('button', 'do', sum);
      b.textContent = 'Bring back';
      b.title = 'Put it back on the board where it was';
      b.onclick = (e) => { e.preventDefault(); bringBack(t, b); };
      const held = tag('div', 'held', row);
      const order = (i) => [i.type === 'section' ? 0 : 1, Math.round(i.y / 160), i.x];
      const sorted = t.items.filter((i) => !isLine(i)).sort((a, c) => { const [x, y] = [order(a), order(c)]; return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });
      for (const i of sorted) {
        const el = tag('div', `is-${i.type}`, held); // not the board's own classes
        if (i.type === 'image' && !/\.(mp4|webm)$/.test(i.asset)) { const img = tag('img', '', el); img.src = `${base}/assets/${i.asset}`; img.alt = i.text ?? ''; img.loading = 'lazy'; }
        const words = i.type === 'link' ? [i.text, i.url].filter(Boolean).join('\n') : i.text || { image: /\.(mp4|webm)$/.test(i.asset ?? '') ? 'A video' : '', audio: 'A sound' }[i.type] || '';
        if (words) el.append(words);
        const about = [i.by, { like: 'liked', no: 'crossed out', lock: 'locked in' }[i.mark]].filter(Boolean).join(' · ');
        if (about) tag('small', '', el).textContent = about;
      }
    }
  }
  historyList.scrollTop = scroll;
}
async function revert(c, b) {
  b.disabled = true;
  try {
    const { kept } = await api(c.undone ? 'redo' : 'undo', JSON.stringify({ id: c.id }));
    const said = c.undone ? 'Done again' : 'Undone';
    toast(kept.length ? `${said}, except for ${kept.join('; ')}.` : `${said}.`);
  } catch (err) { toast(`That didn't work: ${err.message}.`); }
  loadHistory();
}
async function bringBack(t, b) {
  b.disabled = true;
  try {
    const { back } = await api('restore', JSON.stringify({ id: t.id }));
    for (let n = 0; n < 40 && back.some((id) => !items.has(id)); n++) await new Promise((r) => setTimeout(r, 25));
    showOnBoard(back, true);
    toast('Back on the board, where it was.');
  } catch (err) { toast(`That didn't come back: ${err.message}.`); }
  loadHistory();
}
/** Selects what is still on the board of `ids`, and shows it. */
function showOnBoard(ids, quiet) {
  const here = ids.filter((id) => items.has(id) && !isLine(items.get(id)));
  if (!here.length) return quiet || toast('That is not on the board any more.');
  const main = here.filter((id) => items.get(id).type !== 'section');
  selected.clear();
  for (const id of main.length ? main : here) selected.add(id);
  autoFit = false;
  render();
  const right = historyBox.hidden ? 0 : innerWidth - historyBox.getBoundingClientRect().left;
  if (innerWidth - right < 320) historyBox.hidden = true; // a phone: the panel covers the board
  fit(selected, historyBox.hidden ? 0 : right);
}
$('#history-open').onclick = () => (historyBox.hidden ? openHistory() : (historyBox.hidden = true));
historyBox.querySelector('.close').onclick = () => { historyBox.hidden = true; board.focus(); };
for (const b of historyBox.querySelectorAll('[role=tab]')) b.onclick = () => { historyTab = b.dataset.tab; drawHistory(); };
historyBox.onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); historyBox.hidden = true; board.focus(); } };
setInterval(() => { if (!historyBox.hidden) drawHistory(); }, 60_000); // "2 min ago" moves on

// ---------------------------------------------------------------- open marks

let lastOpen = null;
$('#open-marks').onclick = () => {
  const open = [...items.values()].filter(isWaiting).sort((a, b) => a.y - b.y || a.x - b.x);
  if (!open.length) return;
  const next = open[(open.findIndex((i) => i.id === lastOpen) + 1) % open.length];
  lastOpen = next.id;
  autoFit = false;
  selected.clear(); selected.add(next.id);
  const r = rect(next.id), k = Math.min(1.5, Math.max(.7, view.k));
  setView(innerWidth / 2 - (r.x + r.w / 2) * k, innerHeight / 2 - (r.y + r.h / 2) * k, k);
  render();
};

// ---------------------------------------------------------------- board name

const nameButton = $('#title button[title=Rename]'), nameInput = $('#title input');
function showName(name) {
  boardName = name;
  document.title = name;
  nameButton.textContent = name;
  rememberBoard();
}
nameButton.onclick = () => {
  stopEditing();
  nameInput.value = boardName;
  nameButton.hidden = true; nameInput.hidden = false;
  nameInput.focus(); nameInput.select();
};
async function closeName(save) {
  if (nameInput.hidden) return;
  nameInput.hidden = true; nameButton.hidden = false;
  if (!save || nameInput.value.trim() === boardName) return;
  try { showName((await api('name', JSON.stringify({ name: nameInput.value }))).name); } catch (err) { toast(`The name wasn't saved: ${err.message}.`); }
}
nameInput.onblur = () => closeName(true);
nameInput.onkeydown = (e) => {
  e.stopPropagation();
  if (e.key === 'Enter' || e.key === 'Escape') { closeName(e.key === 'Enter'); board.focus(); }
};

const compare = comparison(base, recall, remember, hush, () => me, async id => {
  for (let n = 0; !items.has(id) && n < 30; n++) await new Promise(r => setTimeout(r, 50));
  showOnBoard([id], true);
}, toast);

// ---------------------------------------------------------------- start

async function load() {
  const data = await (await fetch(`${base}/board`)).json();
  showName(data.name);
  // What the server doesn't have was deleted, unless it is new here and still on its way.
  const known = new Set([...data.items.map((i) => i.id), draft, ...queue.filter((op) => op.op === 'put').map((op) => op.item.id)]);
  receive({ put: data.items, del: [...items.keys()].filter((id) => !known.has(id)) });
  render();
}
setTool('select');
setView(innerWidth / 2, innerHeight / 2, 1);
await load();
const lastView = JSON.parse(recall(viewKey) ?? 'null');
if (lastView) { autoFit = false; setView(lastView.x, lastView.y, lastView.k); }
if (autoFit) fit();
document.fonts.addEventListener('loadingdone', () => render()); // notes change size when the handwriting arrives
for (const type of ['pointerdown', 'wheel', 'keydown']) addEventListener(type, () => { autoFit = false; }, { capture: true, passive: true });

const events = new EventSource(`${base}/events?page=${page}`);
events.addEventListener('comparison', compare.refresh);
events.addEventListener('open', compare.refresh);
// Load again on every connection, so nothing that changed in between is missed.
events.onopen = () => { setConnected(true); load(); connectedAgent.refresh('restore'); };
events.addEventListener('connection', () => connectedAgent.refresh('status'));
events.onerror = () => setConnected(false);
events.addEventListener('items', (e) => receive(JSON.parse(e.data)));
events.addEventListener('name', (e) => showName(JSON.parse(e.data)));
events.addEventListener('history', () => loadHistory());
events.addEventListener('notifications', (e) => showNotifications(JSON.parse(e.data)));
events.addEventListener('agents', (e) => {
  agentsHere = JSON.parse(e.data).map(({ name, ago: was, watching }) => ({ name, at: Date.now() - was, watching }));
  showAgents();
});
events.addEventListener('busy', (e) => {
  others.clear();
  for (const p of JSON.parse(e.data)) if (p.page !== page) for (const id of p.ids) others.set(id, p);
  render();
});
setInterval(announce, 1000);
