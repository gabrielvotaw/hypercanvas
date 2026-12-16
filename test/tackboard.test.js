import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Boards, clean } from '../src/boards.js';
import { sniff } from '../src/images.js';
import { box, findSpot } from '../src/layout.js';
import { arrowPath, strokePath } from '../public/geometry.js';
import { serve } from '../src/server.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
// A tenth of a second of silence, as a WAV file.
const WAV = (() => {
  const n = 800, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  return b;
})();
const folder = () => fs.mkdtemp(path.join(os.tmpdir(), 'tackboard-'));
const note = (id, text, more = {}) => ({ op: 'put', item: { id, type: 'note', text, x: 0, y: 0, w: 240, ...more } });

async function site(t, options = {}) {
  const data = await folder();
  const app = await serve({ data, port: 0, ...options });
  t.after(() => app.close());
  const key = app.startLink.split('/').pop();
  const post = (url, body) => fetch(app.address + url, { method: 'POST', body: typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body) });
  const { id } = await (await post('/boards', { name: 'Test', key })).json();
  const base = `/b/${id}`;
  const text = async (url, body) => { const r = await (body === undefined ? fetch(`${app.address}${base}/agent${url}`) : post(`${base}/agent${url}`, body)); return r.text(); };
  return { app, data, key, post, id, base, agent: text, board: await app.boards.open(id) };
}

test('boards survive a restart', async () => {
  const dir = await folder();
  const board = await new Boards(dir).create('  My   board ');
  const { asset } = await board.addAsset(PNG);
  await board.apply([note('note-1', 'hello'), { op: 'put', item: { id: 'img-1', type: 'image', asset, x: 1, y: 2 } }]);
  const again = await new Boards(dir).open(board.id);
  assert.equal(again.name, 'My board');
  assert.deepEqual(again.all(), board.all());
  assert.equal(again.bytes, PNG.length);
});

test('a link that is wrong, or tries to reach other files, finds nothing', async (t) => {
  const { app, base } = await site(t);
  for (const p of ['/b/aaaaaaaaaaaaaaaaaaaaaa', '/b/..%2f..%2fetc', '/b/', `${base}/assets/..%2fboard.json`, `${base}/assets/..%2f..%2fstart-key`, '/data/start-key', '/server.js', '/..%2fserver.js']) {
    assert.equal((await fetch(app.address + p)).status, 404, p);
  }
});

test('only the start key makes boards', async (t) => {
  const { post, key } = await site(t);
  assert.equal((await post('/boards', { name: 'x' })).status, 403);
  assert.equal((await post('/boards', { name: 'x', key: key.replace(/./g, '0') })).status, 403);
  assert.equal((await post('/boards', { name: 'x', key })).status, 200);
});

test('two people change the same note at once and both changes stay', async () => {
  const board = await new Boards(await folder()).create('x');
  await board.apply([note('note-1', 'old')]);
  await Promise.all([
    board.apply([{ op: 'patch', id: 'note-1', set: { x: 500, y: 40 } }]),
    board.apply([{ op: 'patch', id: 'note-1', set: { text: 'new' }, was: 'old' }]),
  ]);
  const n = board.items.get('note-1');
  assert.deepEqual([n.x, n.y, n.text], [500, 40, 'new']);
  assert.equal(board.items.size, 1);
});

test('two people rewrite the same words and both versions stay', async () => {
  const board = await new Boards(await folder()).create('x');
  await board.apply([note('note-1', 'old')]);
  await board.apply([{ op: 'patch', id: 'note-1', set: { text: 'ana' }, was: 'old' }]);
  await board.apply([{ op: 'patch', id: 'note-1', set: { text: 'ben' }, was: 'old' }]);
  assert.deepEqual(board.all().map((i) => i.text).sort(), ['ana', 'ben']);
});

test('a batch with something invalid changes nothing', async () => {
  const board = await new Boards(await folder()).create('x');
  await assert.rejects(board.apply([note('note-1', 'a'), note('../evil', 'b')]));
  assert.equal(board.items.size, 0);
});

test('many changes at once all reach the disk', async () => {
  const dir = await folder();
  const board = await new Boards(dir).create('x');
  await Promise.all([...Array(200).keys()].map((i) => board.apply([note(`note-${i}`, `n ${i}`)])));
  assert.equal((await new Boards(dir).open(board.id)).items.size, 200);
});

test('a snapshot keeps the board as it was before', async () => {
  const dir = await folder();
  const board = await new Boards(dir).create('x');
  await board.apply([note('note-1', 'precious')]);
  board.hour = null; // as if an hour had passed
  await board.apply([{ op: 'del', id: 'note-1' }]);
  const [file] = await fs.readdir(path.join(board.dir, 'snapshots'));
  assert.match(await fs.readFile(path.join(board.dir, 'snapshots', file), 'utf8'), /precious/);
});

test('items are checked', () => {
  const ok = { id: 'note-1', type: 'note', x: 1, y: 2 };
  assert.ok(clean(ok));
  assert.equal(clean({ ...ok, id: '../../evil' }), null);
  assert.equal(clean({ ...ok, type: 'link', url: 'javascript:alert(1)' }), null);
  assert.equal(clean({ ...ok, type: 'link' }), null);
  assert.equal(clean({ ...ok, type: 'image', asset: '../../etc/passwd' }), null);
  assert.equal(clean({ ...ok, type: 'image' }), null);
  assert.deepEqual(clean({ ...ok, evil: 1, mark: 'evil', by: ' ' }), ok);
});

test('sound files are told apart from videos and text', () => {
  const mp4 = (brand, ...tracks) => Buffer.concat([Buffer.from(`\0\0\0\x18ftyp${brand}\0\0\0\0`, 'latin1'), ...tracks.map((t) => Buffer.from(`\0\0\0\x21hdlr\0\0\0\0\0\0\0\0${t}`, 'latin1'))]);
  assert.equal(sniff(WAV), 'wav');
  assert.equal(sniff(Buffer.from('ID3\x04\0\0', 'latin1')), 'mp3');
  assert.equal(sniff(Buffer.from([0xff, 0xfb, 0x90, 0x64, 0, 0])), 'mp3');
  assert.equal(sniff(Buffer.from([0xff, 0xfe, 0x68, 0, 0x69, 0])), null); // UTF-16 text
  assert.equal(sniff(Buffer.from('OggS\0\x02', 'latin1')), 'ogg');
  assert.equal(sniff(Buffer.from('fLaC\0\0', 'latin1')), 'flac');
  assert.equal(sniff(mp4('M4A ', 'soun')), 'm4a');
  assert.equal(sniff(mp4('isom', 'soun')), 'm4a');
  assert.equal(sniff(mp4('isom', 'vide', 'soun')), 'mp4');
});

test('sound is kept as an audio item, never as an image', async () => {
  const board = await new Boards(await folder()).create('x');
  const { asset, type, w, h } = await board.addAsset(WAV);
  assert.deepEqual([asset.split('.')[1], type, w, h], ['wav', 'audio', 300, undefined]);
  const at = { id: 'sound-1', x: 0, y: 0, asset };
  assert.ok(clean({ ...at, type: 'audio' }));
  assert.equal(clean({ ...at, type: 'image' }), null);
  assert.equal(clean({ ...at, type: 'audio', asset: (await board.addAsset(PNG)).asset }), null);
});

test('changes reach other people live', async (t) => {
  const { app, base, post } = await site(t);
  const stop = new AbortController();
  t.after(() => stop.abort());
  const reader = (await fetch(`${app.address}${base}/events`, { signal: stop.signal })).body.pipeThrough(new TextDecoderStream()).getReader();
  await reader.read();
  await post(`${base}/ops`, { ops: [note('note-1', 'hi')] });
  assert.match((await reader.read()).value, /event: items\ndata: .*"text":"hi"/);
});

test('uploads: images are served safely, other files are refused', async (t) => {
  const { app, base, post } = await site(t);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><script>alert(1)</script></svg>';
  const { asset } = await (await post(`${base}/assets`, svg)).json();
  const res = await fetch(`${app.address}${base}/assets/${asset}`);
  assert.match(res.headers.get('content-security-policy'), /sandbox/);
  assert.equal((await post(`${base}/assets`, 'just text')).status, 400);
  const part = await fetch(`${app.address}${base}/assets/${asset}`, { headers: { range: 'bytes=0-3' } });
  assert.deepEqual([part.status, await part.text()], [206, '<svg']);
});

test('an agent reads the inbox, replies, and the mark closes', async (t) => {
  const { board, agent } = await site(t);
  await board.apply([note('note-1', 'What next?', { open: true, by: 'Ana' }), note('note-2', 'Idea', { x: 400, mark: 'no', fresh: true })]);
  assert.match(await agent(''), /agent"/);
  const inbox = await agent('/inbox');
  assert.match(inbox, /Crossed out:\n {2}note-2/);
  assert.match(inbox, /note-1 {2}question from Ana\n {2}What next\?/);
  const id = (await agent('/reply/note-1', 'Ship it')).split(' ')[0];
  assert.deepEqual([board.items.get(id).agent, board.items.get(id).by, board.items.get('note-1').open], [true, 'Agent', undefined]);
  assert.ok(board.all().some((i) => i.type === 'arrow' && i.from === 'note-1' && i.to === id));
  await agent('/done/note-2', '');
  assert.deepEqual([board.items.get('note-2').mark, board.items.get('note-2').fresh], ['no', undefined]);
  assert.equal(await agent('/inbox'), 'Nothing new.\n');
});

test('an agent can add images, links, headings and text that looks like markup', async (t) => {
  const { board, agent } = await site(t);
  const add = async (q, body) => board.items.get((await agent(`/add${q}`, body)).split(' ')[0]);
  assert.equal((await add('?caption=One', PNG)).text, 'One');
  const sound = await add('?caption=Theme', WAV);
  assert.deepEqual([sound.type, sound.text], ['audio', 'Theme']);
  assert.match(await agent('/ls'), /audio {2}http:\S+\.wav Theme/);
  assert.equal((await add('', 'https://example.com/a')).type, 'link');
  assert.equal((await add('?heading=1&as=Codex', 'Title')).by, 'Codex');
  assert.equal((await add('', '<b>bold & "quoted"</b>')).text, '<b>bold & "quoted"</b>');
  assert.match(await agent('/add', Buffer.from([0, 159, 146, 150])), /^Error: that file type/);
});

test('an agent cannot change what is locked in, or change things with a plain visit', async (t) => {
  const { board, agent } = await site(t);
  await board.apply([note('note-1', 'final', { mark: 'lock' })]);
  assert.match(await agent('/rm/note-1', ''), /locked in/);
  assert.match(await agent('/edit/note-1', 'changed'), /locked in/);
  assert.match(await agent('/rm/note-1'), /POST/);
  assert.equal(board.items.get('note-1').text, 'final');
});

test('an agent can wait for the next mark', async (t) => {
  const { board, agent } = await site(t);
  await board.apply([note('note-1', 'hm')]);
  const waiting = agent('/inbox?wait=1');
  await new Promise((r) => setTimeout(r, 100));
  await board.apply([{ op: 'patch', id: 'note-1', set: { mark: 'like', fresh: true } }]);
  assert.match(await waiting, /Liked:\n {2}note-1/);
  assert.equal(board.watchers.size, 0);
});

test('a reply lands next to its note, without covering anything', () => {
  const at = (x, y) => ({ id: `n-${x}-${y}`, type: 'note', text: 'hi', w: 240, x, y });
  const anchor = at(400, 0), items = [at(0, 0), anchor, at(0, 300)];
  const spot = findSpot(items, box({ type: 'note', text: 'reply', w: 240 }), anchor);
  assert.deepEqual([spot.x, spot.y], [400, 124]);
});

test('arrows curve between boxes and go straight when asked', () => {
  const a = { x: 0, y: 0, w: 100, h: 50 }, b = { x: 300, y: 200, w: 100, h: 50 };
  assert.match(arrowPath(a, b).shaft, /^M50,56C.* 350,186$/);
  assert.doesNotMatch(arrowPath(a, b, true).shaft, /C/);
  assert.equal(strokePath('0,0 10,0 20,10'), 'M0,0Q10,0 15,5L20,10');
  assert.equal(strokePath('rubbish'), '');
});
