import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Boards, clean } from '../src/boards.js';
import { sniff } from '../src/images.js';
import { box, findSpot, replySpot } from '../public/layout.js';
import { arrowPath, strokePath } from '../public/geometry.js';
import { GAP, HEAD, PAD, sectionFor, settle, shrunk, tidied } from '../public/sections.js';
import { find } from '../public/search.js';
import { serve } from '../src/server.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
// A tenth of a second of silence, as a WAV file.
const WAV = (() => {
  const n = 800, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  return b;
})();
const folder = () => fs.mkdtemp(path.join(os.tmpdir(), 'hypercanvas-'));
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

function comparisonClient({ app, base }, voter) {
  return async (input, status = 200) => {
    const read = typeof input === 'string';
    const res = await fetch(app.address + base + '/comparison' + (read ? '?id=' + input : ''), {
      headers: { 'X-Voter': voter.repeat(32) }, method: read ? 'GET' : 'POST', body: read ? undefined : JSON.stringify(input),
    });
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data));
    return data;
  };
}

test('blind widgets keep separate votes, geometry, feedback and progress through restart and restore', async t => {
  const info = await site(t);
  const { board, data, agent } = info;
  const a = comparisonClient(info, 'a'), b = comparisonClient(info, 'b');
  const { asset } = await board.addAsset(WAV);
  await board.apply([note('first', 'Hello', { by: 'Sam', mark: 'lock' }),
    note('second', 'Secret caption', { type: 'audio', asset, by: 'Alex' })]);
  const start = { action: 'start', title: 'Which take?', ids: ['first', 'second'], shuffle: false, passes: 2 };
  const { id } = await a(start);
  const other = await b({ ...start, blind: false });
  assert.equal((await b(other.id)).options[1].by, 'Alex');
  assert.deepEqual((await a(id)).options, [{ text: 'Hello' }, { asset }]);
  const first = { id, round: 0 };
  await a({ ...first, action: 'next' }, 400);
  await a({ ...first, action: 'save' }, 400);
  await a({ ...first, action: 'vote', picks: [2] }, 400);
  await a({ ...first, action: 'vote', picks: [1] });
  await a({ ...first, action: 'vote', picks: [0], feedback: 'Clearer' });
  assert.equal((await b(id)).mine, undefined);
  await b({ ...first, action: 'vote', picks: [0, 1] });
  assert.equal((await a(id)).count, 2);
  assert.equal((await a(other.id)).count, 0);
  await board.apply([{ op: 'patch', id, set: { x: 999, w: 800, h: 600 } }]);
  const restored = await new Boards(data).open(board.id);
  assert.equal(restored.items.get(id).w, 800);
  assert.deepEqual(restored.comparisons.get(id), JSON.parse(JSON.stringify(board.comparisons.get(id))));
  await a({ ...first, action: 'next' });
  await b({ ...first, action: 'vote', picks: [0] }, 409);
  const settled = await board.settle([id], 'Sam');
  await a(id, 404);
  await board.restore(settled.id);
  assert.equal((await b(id)).round, 1);
  await b({ id, round: 1, action: 'vote', picks: [] });
  await b({ id, round: 1, action: 'next' });
  const result = await a(id);
  assert.equal(result.outcome, 'Winner · #1');
  assert.deepEqual(result.rows.map(r => r.points), [0.75, 0.25]);
  assert.equal(result.rounds[0].options[1].text, 'Secret caption');
  assert.equal(result.rows[0].rejected, 1);
  assert.equal(result.rounds[0].ballots[0].feedback, 'Clearer');
  const save = { id, round: 2, action: 'save', by: 'Kim' };
  const [{ saved }, again] = await Promise.all([a(save), b(save)]);
  assert.equal(saved, again.saved);
  assert.equal(board.all().length, 5);
  assert.match(await agent('/show/' + saved), /Which take\?[\s\S]*Winner · #1[\s\S]*\[first\][\s\S]*\[second\]/);
});

test('reviewing a blind round revises only my ballot without advancing other voters', async t => {
  const info = await site(t);
  const a = comparisonClient(info, 'a'), b = comparisonClient(info, 'b'), late = comparisonClient(info, 'c');
  await info.board.apply([note('left', 'One'), note('right', 'Two')]);
  const { id } = await a({ action: 'start', ids: ['left', 'right'], passes: 2 });
  const first = await a(id);
  const round = { id, round: 0 };
  await a(id + '&round=1', 400);
  await a({ ...round, action: 'vote', picks: [0], feedback: 'Original' });
  await b({ ...round, action: 'vote', picks: [1], feedback: 'Other' });
  await a({ ...round, action: 'next' });
  const previous = await a(id + '&round=0');
  assert.deepEqual(previous.options, first.options);
  assert.equal(previous.mine.feedback, 'Original');
  assert.doesNotMatch(JSON.stringify(previous), /Other|voters|ballots|label/);
  const edit = { ...round, action: 'revise', picks: [1], feedback: 'Better' };
  await late(edit, 400);
  await a(edit);
  assert.equal((await b(id)).round, 1);
  assert.equal((await b(id + '&round=0')).mine.feedback, 'Other');
  assert.equal((await a(id + '&round=0')).count, 2);
  const { viewComparison } = await import('../src/comparison.js');
  const restored = await new Boards(info.data).open(info.id);
  assert.equal(viewComparison(restored, id, 'a'.repeat(32), 0).mine.feedback, 'Better');
  await b({ id, round: 1, action: 'vote', picks: [] });
  await b({ id, round: 1, action: 'next' });
  await a(edit, 409);
  const result = await a(id);
  assert.equal(result.rows[0].wins, 2);
  assert.equal(result.rounds[0].options[1].wins, 2);
  assert.doesNotMatch(JSON.stringify(result), /Original|voters/);
});

test('pairwise widgets cover every pair, snapshot entries, distinguish ties and rejection', async t => {
  const info = await site(t), client = comparisonClient(info, 'c');
  const ids = ['red1', 'blue', 'green'];
  await info.board.apply(ids.map(id => note(id, id, { by: 'Sam' })));
  await client({ action: 'start', ids: ['red1', 'red1'] }, 400);
  await client({ action: 'start', ids: ['red1', 'gone'] }, 400);
  for (const picks of [[0, 1], []]) {
    const { id, rounds } = await client({ action: 'start', ids, pairwise: true });
    assert.equal(rounds, 3);
    if (picks.length) await info.board.apply([{ op: 'patch', id: 'red1', set: { text: 'edited' } }]);
    for (let round = 0; round < rounds; round++) {
      await client({ id, round, action: 'vote', picks });
      await client({ id, round, action: 'next' });
    }
    const result = await client(id);
    assert.equal(new Set(result.rounds.map(r => r.options.map(o => o.source).sort().join())).size, 3);
    assert.equal(result.outcome, picks.length ? 'Tie · #1, #2, #3' : 'All rejected');
    if (picks.length) assert.doesNotMatch(JSON.stringify(result), /edited/);
  }
});

test('MCP creates 27 three-way rounds in one widget and reads revealed results', async t => {
  const info = await site(t);
  const { spawn } = await import('node:child_process');
  const { createInterface } = await import('node:readline');
  const child = spawn(process.execPath, ['src/codex-mcp.js'], { windowsHide: true, env: {
    ...process.env, HYPERCANVAS_AGENT: info.app.address + info.base + '/agent', HYPERCANVAS_SESSION: '',
  } });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function call(command, body) {
    child.stdin.write(JSON.stringify({ id: 1, method: 'tools/call', params: { name: 'board', arguments: { command, body } } }) + '\n');
    const { result } = JSON.parse((await lines.next()).value);
    assert.equal(result.isError, false, result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  const { asset } = await call('upload', PNG.toString('base64'));
  const rounds = Array.from({ length: 27 }, (_, i) => ({
    prompt: 'Choose draft ' + i, options: [{ label: 'Aster', text: 'First' }, { label: 'Rose', asset }, { label: 'Lily', text: 'Third' }],
  }));
  const { id } = await call('compare', JSON.stringify({ title: 'Models', rounds, shuffle: false }));
  assert.equal(info.board.all().length, 1);
  assert.equal(info.board.items.get(id).type, 'comparison');
  assert.equal(info.board.history().changes[0].who, 'Codex');
  const client = comparisonClient(info, 'b');
  assert.doesNotMatch(JSON.stringify(await call('results/' + id)), /Aster|Rose|Lily/);
  for (let round = 0; round < 27; round++) {
    await client({ id, round, action: 'vote', picks: [0, 2], feedback: 'Good' });
    await client({ id, round, action: 'next' });
  }
  const result = await call('results/' + id);
  assert.equal(result.outcome, 'Tie · Aster, Lily');
  assert.equal(result.rows[0].points, 13.5);
  assert.equal(result.rounds[26].ballots[0].feedback, 'Good');
  assert.equal((await call('results/' + id + '?summary=1')).rounds, undefined);
  assert.equal((await call('results/' + id + '?round=27')).prompt, 'Choose draft 26');
  assert.match(await info.agent('/ls'), /27\/27 completed/);
  assert.equal(info.board.all().length, 1);
});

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

test('section gives an agent a full handoff in reading order, including related comments', async (t) => {
  const { board, agent, app, base } = await site(t);
  const url = app.address + base;
  const { asset } = await board.addAsset(PNG);
  const words = 'Research\n\n' + 'A long note. '.repeat(50) + '\n  Keep this indent.';
  const caption = 'Picture details. '.repeat(30) + '\nFinal caption.';
  const comment = 'Review. '.repeat(50) + 'Ready?';
  await board.apply([
    { op: 'put', item: { id: 'sec-1', type: 'section', text: 'Launch', x: 0, y: 0, w: 900, h: 900 } },
    { op: 'put', item: { id: 'pic-1', type: 'image', in: 'sec-1', asset, text: caption, mark: 'like', x: 400, y: 60 } },
    note('note-1', words, { in: 'sec-1', mark: 'lock', by: 'Ana', x: 24, y: 60 }),
    note('note-2', 'Old design', { in: 'sec-1', mark: 'no', re: 'pin-2', y: 600 }),
    note('outside', 'Unrelated note'),
    { op: 'put', item: { id: 'pin-1', type: 'pin', on: 'pic-1', text: comment, open: true, x: 410, y: 80 } },
    { op: 'put', item: { id: 'pin-2', type: 'pin', on: 'sec-1', text: 'Earlier idea', x: 10, y: 10 } },
    { op: 'put', item: { id: 'pin-3', type: 'pin', on: 'outside', text: 'Unrelated comment', x: 10, y: 10 } },
    { op: 'put', item: { id: 'arrow-1', type: 'arrow', from: 'note-1', to: 'pic-1' } },
  ]);
  const out = await agent('/section/sec-1');
  assert.ok(out.startsWith('sec-1  section\nLaunch'));
  assert.ok(out.includes(`note-1  note  [Ana, locked in]\n${words}`));
  assert.ok(out.includes(`pic-1  image  ${url}/assets/${asset}  [liked]\n${caption}`));
  assert.ok(out.indexOf(words) < out.indexOf(caption));
  assert.match(out, /\[crossed out\]  \(reply to pin-2\)\nOld design/);
  assert.ok(out.includes(`pin on pic-1  [not resolved]  ${url}/agent/show/pin-1\n${comment}`));
  assert.ok(out.includes(`pin on sec-1  [resolved]  ${url}/agent/show/pin-2\nEarlier idea`));
  assert.match(out, /note-1 -> pic-1/);
  assert.doesNotMatch(out, /Unrelated|pin-3|see show/);
  assert.match(await agent('/ls'), /see show\/note-1/);
  assert.match(await agent(''), /section\/ID/);
  assert.equal(board.history().changes.length, 0);
});

test('section distinguishes empty, missing and non-section IDs', async (t) => {
  const { board, agent, app, base } = await site(t);
  await board.apply([note('note-1', 'Draft')]);
  const id = (await agent('/add?section=1', 'Ideas')).split(' ')[0];
  assert.match(await agent(`/section/${id}`), /\(empty\)/);
  const read = (id) => fetch(`${app.address}${base}/agent/section/${id}`);
  assert.equal((await read('missing')).status, 404);
  const wrong = await read('note-1');
  assert.equal(wrong.status, 400);
  assert.match(await wrong.text(), /not a section/);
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

test('replies try all four sides and stay adjacent even on a packed board', () => {
  const size = { w: 240, h: 100 };
  const at = (x, y) => ({ id: `note-${x}-${y}`, type: 'note', x, y, ...size });
  const source = at(0, 0), items = [source];
  const reply = () => replySpot(items, size, source, (i) => i);
  for (const [x, y] of [[0, 140], [280, 0], [-280, 0], [0, -140]]) {
    assert.deepEqual(reply(), { x, y });
    items.push(at(x, y));
  }
  items.push(at(0, 9000));
  const p = reply();
  assert.equal(Math.abs(p.x), 280);
  assert.equal(Math.abs(p.y), 40, 'offset the reply to leave more of the covered note visible');
});

test('replying to a screenshot uses the space under the adjacent link without growing the frame', () => {
  const section = { id: 'canvas', type: 'section', x: 0, y: 0, w: 712, h: 556 };
  const image = { id: 'screen', type: 'image', in: section.id, x: 24, y: 277, w: 360, h: 250 };
  const link = { id: 'repo', type: 'link', in: section.id, x: 408, y: 277, w: 280, h: 64 };
  const above = { id: 'intro', type: 'note', in: section.id, x: 24, y: 56, w: 240, h: 194 };
  const size = { w: 240, h: 100 };
  const p = replySpot([section, image, link, above], size, image, i => i);
  assert.equal(p.in, section.id);
  assert.ok(p.x >= image.x + image.w && p.x + size.w <= section.w - PAD);
  assert.ok(p.y >= link.y + link.h + PAD && p.y + size.h <= section.h - PAD);
});

test('a reply fits between two cards below a wide image', () => {
  const frame = { id: 'frame', type: 'section', x: 0, y: 0, w: 768, h: 420 };
  const image = { id: 'image', type: 'image', in: frame.id, x: 24, y: 56, w: 720, h: 200 };
  const left = { type: 'note', x: 24, y: 296, w: 216, h: 100 };
  const right = { type: 'note', x: 528, y: 296, w: 216, h: 100 };
  const p = replySpot([frame, image, left, right], { w: 240, h: 100 }, image, i => i);
  assert.deepEqual(p, { x: 264, y: 296, in: frame.id });
});

test('a reply in a crowded section stays by its source even with a distant last row', async (t) => {
  const { board, agent } = await site(t);
  await board.apply([
    { op: 'put', item: { id: 'sec-1', type: 'section', x: 0, y: 0, w: 600, h: 10000 } },
    note('source', 'Question', { x: PAD, y: HEAD, in: 'sec-1' }),
    note('right', 'Right', { x: PAD + 280, y: HEAD, in: 'sec-1' }),
    note('below', 'Below', { x: PAD, y: HEAD + 124, in: 'sec-1' }),
    note('last', 'Last', { x: PAD, y: 9700, in: 'sec-1' }),
  ]);
  const id = (await agent('/reply/source', 'Reply')).split(' ')[0];
  const reply = board.items.get(id);
  assert.equal(reply.in, 'sec-1');
  assert.equal(reply.re, 'source');
  assert.ok(reply.y <= HEAD + 124 && reply.x <= PAD + 280);
});

test('a reply next to something in a section goes in it, and the section grows to hold it', async (t) => {
  const { board, agent } = await site(t);
  await board.apply([
    { op: 'put', item: { id: 'sec-1', type: 'section', text: 'Ideas', x: 0, y: 0, w: 600, h: 200 } },
    note('note-1', 'First', { x: 24, y: 56, in: 'sec-1' }),
    note('note-2', 'Second', { x: 300, y: 56, in: 'sec-1' }),
    note('note-3', 'Below the section', { x: 0, y: 400 }),
  ]);
  const id = (await agent('/reply/note-1', 'An answer')).split(' ')[0];
  const reply = board.items.get(id), section = board.items.get('sec-1'), b = box(reply);
  assert.equal(reply.in, 'sec-1');
  assert.ok(b.y + b.h <= section.y + section.h && b.x + b.w <= section.x + section.w, 'the section holds all of it');
  assert.ok(board.items.get('note-3').y >= section.y + section.h, 'and what it grew into moved out of the way');
});

test('arrows curve between boxes and go straight when asked', () => {
  const a = { x: 0, y: 0, w: 100, h: 50 }, b = { x: 300, y: 200, w: 100, h: 50 };
  assert.match(arrowPath(a, b).shaft, /^M50,56C.* 350,186$/);
  assert.doesNotMatch(arrowPath(a, b, true).shaft, /C/);
  assert.equal(strokePath('0,0 10,0 20,10'), 'M0,0Q10,0 15,5L20,10');
  assert.equal(strokePath('rubbish'), '');
});

test('steep sideways arrows leave the top or bottom and enter the facing side', () => {
  const a = { x: 61, y: 270, w: 326, h: 290 };
  const b = { x: 463, y: 512, w: 326, h: 272 };
  const down = arrowPath(a, b);
  assert.match(down.shaft, /^M224,566C224,[\d.]+ [\d.]+,648 449,648$/);
  assert.match(down.head, /^M457,648L/);
  assert.match(arrowPath(b, a).shaft, /^M626,506C626,[\d.]+ [\d.]+,415 401,415$/);
  assert.match(arrowPath(a, { ...b, y: 280 }).shaft, /^M393,415C/);
  assert.match(arrowPath(a, { ...b, x: 900 }).shaft, /^M393,415C/);
  assert.doesNotMatch(arrowPath(a, b, true).shaft, /C/);
});

test('a section belongs to what has its middle inside, preferring the one it is in', () => {
  const big = { id: 'big', type: 'section', x: 0, y: 0, w: 1000, h: 1000 }, small = { id: 'small', type: 'section', x: 100, y: 100, w: 300, h: 300 };
  const note = { x: 150, y: 150, w: 100, h: 50 };
  assert.equal(sectionFor([big, small], note), 'small');
  assert.equal(sectionFor([big, small], note, 'big'), 'big');
  assert.equal(sectionFor([big, small], { ...note, x: 2000 }, 'big'), undefined);
});

test('a section grows around what it holds and pushes its neighbours, whole sections at once', () => {
  const s = (id, x, y, w, h) => ({ id, type: 'section', x, y, w, h });
  const n = (id, x, y, more) => ({ id, type: 'note', x, y, w: 200, h: 60, ...more });
  const items = [
    s('a', 0, 0, 300, 200), n('in-a', 40, 160, { in: 'a' }),         // pokes out of the bottom
    s('b', 0, 240, 300, 200), n('in-b', 24, 300, { in: 'b' }),       // below a, 40 apart
    { id: 'pin-b', type: 'pin', on: 'in-b', x: 50, y: 310 },
    n('loose', 320, 0),                                              // beside a, never in the way
    n('under', 100, 100),                                            // in the way already: left alone
  ];
  const moves = settle(items, (i) => i);
  assert.deepEqual(moves.get('a'), { x: 0, y: 0, w: 300, h: 244 });
  const pushed = 244 + GAP - 240;
  assert.deepEqual(moves.get('b'), { x: 0, y: 240 + pushed, w: 300, h: 200 });
  assert.deepEqual(moves.get('in-b'), { x: 24, y: 300 + pushed });
  assert.deepEqual(moves.get('pin-b'), { x: 50, y: 310 + pushed });
  assert.equal(moves.has('loose'), false);
  assert.equal(moves.has('under'), false);
  assert.equal(settle(items.map((i) => ({ ...i, ...moves.get(i.id) })), (i) => i).size, 0); // settled stays settled
});

test('items are kept in sections, and sections need a size', () => {
  assert.equal(clean({ id: 'note-1', type: 'note', x: 0, y: 0, in: 'sect-1' }).in, 'sect-1');
  assert.equal(clean({ id: 'sect-1', type: 'section', x: 0, y: 0 }), null);
  assert.equal(clean({ id: 'sect-1', type: 'section', x: 0, y: 0, w: 10, h: 10, in: 'sect-2' }).in, undefined);
  assert.equal(clean({ id: 'note-1', type: 'note', x: 0, y: 0, in: '../x' }).in, undefined);
});

test('an agent adds sections, adds into them, moves them and deletes them', async (t) => {
  const { board, agent } = await site(t);
  await board.apply([note('note-1', 'next door', { x: 700, y: 60 })]);
  const sect = (await agent('/add?section=1&at=0,0', 'Ideas')).split(' ')[0];
  assert.deepEqual([board.items.get(sect).type, board.items.get(sect).text], ['section', 'Ideas']);
  const ids = [];
  for (const text of ['one', 'two', 'three', 'four']) ids.push((await agent(`/add?in=${sect}`, text)).split(' ')[0]);
  for (const id of ids) assert.equal(board.items.get(id).in, sect);
  const s = board.items.get(sect);
  assert.equal(s.w, 640);
  for (const id of ids) { const i = board.items.get(id); assert.ok(i.y + box(i).h + PAD <= s.y + s.h, 'it grew to hold them all'); }
  assert.match(await agent('/ls'), new RegExp(`${sect} {2}section {2}Ideas {2}\\[Agent\\]\n {2}${ids[0]} {2}note {2}one`));

  await agent(`/edit/${sect}?at=100,100`, '');
  assert.deepEqual([board.items.get(ids[0]).x, board.items.get(ids[0]).y], [124, 156]);
  await agent(`/rm/${sect}`, '');
  assert.equal(board.items.has(sect), false);
  assert.equal(board.items.get(ids[0]).in, undefined);
  assert.match(await agent(`/add?in=note-1`, 'x'), /not a section/);
});

test('an agent moves what is on the board into a section and out again, locked or not', async (t) => {
  const { board, agent } = await site(t);
  await board.apply([
    note('note-1', 'loose', { x: 2000, y: 0 }),
    note('note-2', 'decided', { x: 2000, y: 400, mark: 'lock' }),
    { op: 'put', item: { id: 'pin-1', type: 'pin', on: 'note-2', x: 2010, y: 410, text: 'why' } },
  ]);
  const sect = (await agent('/add?section=1&at=0,0', 'Kept')).split(' ')[0];
  const s = board.items.get(sect);

  assert.match(await agent(`/edit/note-1?in=${sect}`, ''), /moved into/);
  assert.match(await agent(`/edit/note-2?in=${sect}`, ''), /moved into/);
  for (const id of ['note-1', 'note-2']) {
    const i = board.items.get(id);
    assert.equal(i.in, sect);
    assert.ok(i.x >= s.x && i.y >= s.y + 56 && i.x + i.w <= s.x + board.items.get(sect).w, `${id} sits inside`);
  }
  const n2 = board.items.get('note-2'), pin = board.items.get('pin-1');
  assert.deepEqual([pin.x - n2.x, pin.y - n2.y], [10, 10], 'the pin came along');
  assert.equal(n2.mark, 'lock');
  assert.match(await agent(`/edit/note-2?in=${sect}`, ''), /already/);
  assert.match(await agent('/edit/note-2', 'new words'), /locked in/);
  assert.match(await agent('/edit/note-2?at=2000,2000', ''), /changed/, 'but it can be moved');
  assert.deepEqual([board.items.get('note-2').x, board.items.get('note-2').in, board.items.get('note-2').mark], [2000, undefined, 'lock']);
  assert.deepEqual([board.items.get('pin-1').x - 2000, board.items.get('pin-1').y - 2000], [10, 10], 'with its pin');

  assert.match(await agent('/edit/note-1?in=none', ''), /taken out/);
  const out = board.items.get('note-1');
  assert.equal(out.in, undefined);
  assert.ok(out.x >= s.x + board.items.get(sect).w || out.y >= s.y + board.items.get(sect).h || out.x + out.w <= s.x || out.y <= s.y, 'it ended up outside');
  assert.match(await agent(`/edit/${sect}?in=${sect}`, ''), /sections cannot go inside/);
  assert.match(await agent('/edit/note-1?in=note-2', ''), /not a section/);
});

test('a section pulls in the edges that what left was holding out, and no others', () => {
  const s = { x: 0, y: 0, w: 2 * PAD + 440, h: HEAD + 260 + PAD };    // two rows of two, snug
  const n = (x, y) => ({ x: PAD + x, y: HEAD + y, w: 200, h: 60 });
  const all = [n(0, 0), n(240, 0), n(0, 200), n(240, 200)];
  // The bottom row leaves: the bottom comes up to the top row.
  assert.deepEqual(shrunk(s, s, all, all.slice(0, 2)), { ...s, h: HEAD + 60 + PAD });
  // The right column leaves: the right edge comes in.
  assert.deepEqual(shrunk(s, s, all, [all[0], all[2]]), { ...s, w: 2 * PAD + 200 });
  // The top-left one leaves: the others still reach every edge.
  assert.deepEqual(shrunk(s, s, all, all.slice(1)), s);
  // Room left on purpose stays: the right edge was not held out by anything.
  const roomy = { ...s, w: s.w + 300 };
  assert.deepEqual(shrunk(roomy, roomy, all, [all[0], all[2]]), roomy);
  // A section that was made bigger, with nothing leaving, is left as it is.
  assert.deepEqual(shrunk(roomy, s, all, all), roomy);
  // Moved by its title along with everything in it: nothing left, nothing changes.
  const moved = { ...s, x: 500, y: 500 }, along = all.map((b) => ({ ...b, x: b.x + 500, y: b.y + 500 }));
  assert.deepEqual(shrunk(moved, s, all, along), moved);
  // The last thing leaving keeps the section as it was, ready for more.
  assert.deepEqual(shrunk(s, s, all, []), s);
  // The top row leaving moves the top, and the title, down.
  assert.deepEqual(shrunk(s, s, all, all.slice(2)), { x: 0, y: 200, w: s.w, h: s.h - 200 });
});

test('a section that shrinks while growing elsewhere still makes room', () => {
  const sect = { id: 'sect', type: 'section', x: 0, y: 0, w: 2 * PAD + 200, h: HEAD + 60 + PAD };
  const a = { id: 'a', type: 'note', x: PAD, y: HEAD, w: 200, h: 60, in: 'sect' };
  const below = { id: 'below', type: 'note', x: 0, y: sect.h + GAP, w: 200, h: 60 };
  const moves = settle([sect, { ...a, y: HEAD + 50 }, below], (i) => i, { held: new Map([['sect', [a]]]) });
  assert.deepEqual(moves.get('sect'), { x: 0, y: 50, w: sect.w, h: sect.h }, 'the top came down and the bottom went out');
  assert.deepEqual(moves.get('below'), { x: 0, y: sect.h + GAP + 50 });
});

test('an agent tidies a section by moving and deleting what is in it', async (t) => {
  const { board, agent } = await site(t);
  const sect = (await agent('/add?section=1&at=0,0', 'Tidy')).split(' ')[0];
  const ids = [];
  for (const text of ['one', 'two', 'three', 'four', 'five']) ids.push((await agent(`/add?in=${sect}`, text)).split(' ')[0]);
  const tall = board.items.get(sect).h, bottom = (id) => { const i = board.items.get(id); return i.y + (i.h ?? 0); };
  const last = ids.filter((id) => board.items.get(id).y === Math.max(...ids.map((i) => board.items.get(i).y)));
  for (const id of last.slice(0, -1)) await agent(`/edit/${id}?in=none`, '');
  await agent(`/rm/${last.at(-1)}`, '');
  const s = board.items.get(sect);
  assert.ok(s.h < tall, `it shrank from ${tall} to ${s.h}`);
  assert.equal(s.w, 640, 'its width was left as it was');
  for (const id of ids.filter((i) => board.items.has(i) && board.items.get(i).in === sect)) assert.ok(bottom(id) <= s.y + s.h);
});

test('tidying packs what a section holds into rows, in reading order, and closes in around it', () => {
  const sect = { id: 'sect', type: 'section', x: 0, y: 0, w: 2 * PAD + 3 * 200 + 2 * 24, h: 900 };
  const n = (id, x, y, h = 60) => ({ id, type: 'note', x, y, w: 200, h, in: 'sect' });
  const items = [sect,
    n('c', 500, 300), n('a', 30, 100, 100), n('b', 400, 120),       // a row read left to right
    n('d', 60, 700),                                                // far below, after a gap
    { id: 'pin', type: 'pin', on: 'd', x: 70, y: 710 },
  ];
  const moves = tidied(items, sect, (i) => i), at = (id) => ({ ...items.find((i) => i.id === id), ...moves.get(id) });
  assert.deepEqual([at('a').x, at('a').y], [PAD, HEAD]);
  assert.deepEqual([at('b').x, at('b').y], [PAD + 224, HEAD]);
  assert.deepEqual([at('c').x, at('c').y], [PAD + 448, HEAD]);
  assert.deepEqual([at('d').x, at('d').y], [PAD, HEAD + 100 + 24], 'the next row starts under the tallest');
  assert.deepEqual([at('pin').x, at('pin').y], [PAD + 10, HEAD + 124 + 10], 'pins go with what they are on');
  assert.deepEqual(moves.get('sect'), { w: sect.w, h: HEAD + 124 + 60 + PAD });
  const again = items.map((i) => ({ ...i, ...moves.get(i.id) }));
  assert.equal(tidied(again, again[0], (i) => i).size, 0, 'tidy stays tidy');
});

test('an agent tidies a section in one go', async (t) => {
  const { board, agent } = await site(t);
  const sect = (await agent('/add?section=1&at=0,0', 'Messy')).split(' ')[0];
  const ids = [];
  for (const text of ['one', 'two', 'three', 'four']) ids.push((await agent(`/add?in=${sect}`, text)).split(' ')[0]);
  await agent(`/rm/${ids[1]}`, ''); // top right and bottom left: every edge is still held out
  await agent(`/rm/${ids[2]}`, '');
  const tall = board.items.get(sect).h;
  assert.equal(await agent(`/tidy/${sect}`, ''), `${sect} tidied.\n`);
  const s = board.items.get(sect), one = board.items.get(ids[0]), four = board.items.get(ids[3]);
  assert.deepEqual([one.x, one.y, four.y], [s.x + PAD, s.y + HEAD, s.y + HEAD], 'both on the first row');
  assert.ok(s.h < tall);
  assert.equal(await agent(`/tidy/${sect}`, ''), `${sect} is tidy already.\n`);
  assert.match(await agent(`/tidy/${ids[0]}`, ''), /not a section/);
});

test('an agent swaps the file of a picture for another, keeping its width', async (t) => {
  const { board, agent } = await site(t);
  const id = (await agent('/add', PNG)).split(' ')[0];
  const first = board.items.get(id);
  await board.apply([{ op: 'patch', id, set: { w: 300, h: 300 } }]);
  const wide = Buffer.from(PNG); wide.writeUInt32BE(2, 16); // the same picture, twice as wide
  assert.equal(await agent(`/edit/${id}`, wide), `${id} changed.\n`);
  const now = board.items.get(id);
  assert.notEqual(now.asset, first.asset);
  assert.deepEqual([now.type, now.w, now.h, now.text], ['image', 300, 150, undefined], 'no bytes ended up as text');

  assert.match(await agent(`/edit/${id}`, WAV), /takes a picture or video/);
  const sound = (await agent('/add', WAV)).split(' ')[0];
  assert.match(await agent(`/edit/${sound}`, PNG), /takes a sound/);

  const note = (await agent('/add', 'words')).split(' ')[0];
  assert.match(await agent(`/edit/${note}`, PNG), /no file to swap/);
  await board.apply([{ op: 'patch', id, set: { mark: 'lock' } }]);
  assert.match(await agent(`/edit/${id}`, PNG), /locked in/);
});

test('pages say what they are busy with, and are forgotten when they stop saying it', async (t) => {
  const { app, base, board, post } = await site(t);
  await board.apply([note('note-1', 'hello'), note('note-2', 'there', { x: 300 })]);
  const told = [];
  board.watchers.add((event, data) => event === 'busy' && told.push(data));

  const res = await post(`${base}/busy`, { page: 'page-one-1', name: 'Sam', doing: 'writing', ids: ['note-1'] });
  assert.equal(res.status, 200);
  assert.deepEqual(board.busyWith('note-1'), { name: 'Sam', doing: 'writing', ids: ['note-1'], until: board.present.get('page-one-1').until });
  assert.deepEqual(told.at(-1), [{ page: 'page-one-1', name: 'Sam', doing: 'writing', ids: ['note-1'] }]);
  await post(`${base}/busy`, { page: 'page-one-1', name: 'Sam', doing: 'writing', ids: ['note-1'] });
  assert.equal(told.length, 1, 'saying the same again tells nobody');

  board.busy('page-one-1', {});
  assert.equal(board.busyWith('note-1'), undefined);
  assert.deepEqual(told.at(-1), []);

  board.busy('page-two-2', { doing: 'moving', ids: ['note-2', '../x'] });
  assert.deepEqual(board.busyWith('note-2').ids, ['note-2'], 'ids that could not be items are dropped');
  board.present.get('page-two-2').until = Date.now() - 1; // as if it stopped saying so
  board.forget();
  assert.equal(board.busyWith('note-2'), undefined);

  assert.equal((await post(`${base}/busy`, { page: 'x', doing: 'writing', ids: ['note-1'] })).status, 400);
  // Its stream closing means the page is gone.
  const stream = await fetch(`${app.address}${base}/events?page=page-three`);
  board.busy('page-three', { doing: 'writing', ids: ['note-1'] });
  await stream.body.cancel();
  for (let n = 0; n < 50 && board.busyWith('note-1'); n++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(board.busyWith('note-1'), undefined);
});

test('agents leave alone what someone is writing in or moving, and see who it is', async (t) => {
  const { board, agent } = await site(t);
  const sect = (await agent('/add?section=1&at=0,0', 'Busy')).split(' ')[0];
  const a = (await agent(`/add?in=${sect}`, 'one')).split(' ')[0], b = (await agent(`/add?in=${sect}`, 'two')).split(' ')[0];
  board.busy('page-one-1', { name: 'Sam', doing: 'writing', ids: [a] });

  assert.match(await agent('/ls'), new RegExp(`${a}  note  one  \\[Sam is writing it now, Agent\\]`));
  for (const [url, body] of [[`/edit/${a}`, 'new words'], [`/edit/${a}?at=500,500`, ''], [`/rm/${a}`, ''], [`/tidy/${sect}`, ''], [`/edit/${sect}?at=900,900`, '']]) {
    assert.match(await agent(url, body), /Sam is writing in .+ right now/, url);
  }
  assert.equal(board.items.get(a).text, 'one');
  assert.match(await agent(`/edit/${b}`, 'still fine'), /changed/);
});

test('making room leaves alone what someone has in hand', () => {
  const s = { id: 'sect', type: 'section', x: 0, y: 0, w: 300, h: 200 };
  const a = { id: 'a', type: 'note', x: 24, y: 100, w: 200, h: 200, in: 'sect' };      // pokes out the bottom
  const below = { id: 'below', type: 'note', x: 0, y: 220, w: 200, h: 60 };
  assert.ok(settle([s, a, below], (i) => i).has('below'));
  assert.equal(settle([s, a, below], (i) => i, { still: new Set(['below']) }).has('below'), false);
});

test('the watch wakes only for what is new, not for what an agent left alone', async (t) => {
  const { board, agent } = await site(t);
  board.quietFor = 50;
  const settled = (p) => Promise.race([p.then(() => true), new Promise((r) => setTimeout(() => r(false), 400))]);
  await board.apply([note('note-1', 'a question?', { open: true }), note('note-2', 'nice', { x: 300 })]);

  // Nothing has been read yet, so what is waiting is new.
  assert.match(await agent('/inbox?wait=1'), /note-1 {2}question/);
  // Read now, and left alone: the next watch keeps waiting...
  const waiting = agent('/inbox?wait=1');
  assert.equal(await settled(waiting), false, 'it did not wake for the old question');
  // ...until something new comes in, and then it shows everything, the old question too.
  await board.apply([{ op: 'patch', id: 'note-2', set: { mark: 'like', fresh: true } }]);
  const text = await waiting;
  assert.match(text, /Liked:\n {2}note-2/);
  assert.match(text, /note-1 {2}question/);

  // Something that comes in between reading the inbox and the next watch is not missed.
  await board.apply([note('note-3', 'another?', { open: true, x: 600 })]);
  assert.match(await agent('/inbox?wait=1'), /note-3 {2}question/);

  // Moving what is waiting is not news, but rewriting a question is.
  await board.apply([{ op: 'patch', id: 'note-1', set: { x: 50 } }]);
  const again = agent('/inbox?wait=1');
  assert.equal(await settled(again), false, 'it did not wake for a move');
  await board.apply([{ op: 'patch', id: 'note-1', set: { text: 'a better question?' } }]);
  assert.match(await again, /a better question/);
});

test('two things are connected by one arrow each way, never two on top of each other', async (t) => {
  const { board, agent } = await site(t);
  const arrowOp = (id, from, to) => ({ op: 'put', item: { id, type: 'arrow', from, to } });
  const arrows = () => board.all().filter((i) => i.type === 'arrow').map((i) => `${i.from}>${i.to}`).sort();
  await board.apply([note('note-a', 'a'), note('note-b', 'b', { x: 400 })]);

  await board.apply([arrowOp('arrow-1', 'note-a', 'note-b')]);
  const saved = await board.apply([arrowOp('arrow-2', 'note-a', 'note-b')]);
  assert.equal(saved['arrow-2'], null, 'the second one is turned down');
  await board.apply([arrowOp('arrow-3', 'note-b', 'note-a'), arrowOp('arrow-4', 'note-b', 'note-a')]); // in one go, too
  assert.deepEqual(arrows(), ['note-a>note-b', 'note-b>note-a'], 'the way back is its own arrow');

  // Putting the same arrow again (an undo, another page) is not a duplicate.
  await board.apply([arrowOp('arrow-1', 'note-a', 'note-b')]);
  // Once the first is gone, a new one can be drawn.
  await board.apply([{ op: 'del', id: 'arrow-1' }, arrowOp('arrow-5', 'note-a', 'note-b')]);
  assert.ok(board.items.has('arrow-5'));

  assert.equal(await agent('/connect/note-a/note-b', ''), 'note-a -> note-b are connected already, by arrow-5.\n');
  assert.deepEqual(arrows(), ['note-a>note-b', 'note-b>note-a']);
});

test('search finds every word, in any order, and lists matches the way the board reads', () => {
  const items = [
    { id: 'n-late', type: 'note', text: 'Launch party', x: 0, y: 900 },
    { id: 's-plan', type: 'section', text: 'Plan', x: 0, y: 0, w: 600, h: 300 },
    { id: 'n-in2', type: 'note', text: 'Launch: the plan for Café day', x: 300, y: 80, in: 's-plan' },
    { id: 'n-in1', type: 'note', text: 'Who runs the LAUNCH plan?', x: 24, y: 80, in: 's-plan', by: 'Sam' },
    { id: 'pin-1', type: 'pin', text: 'launch plan too vague', x: 30, y: 85, on: 'n-in1', open: true },
    { id: 'n-right', type: 'note', text: 'plan B for launch', x: 700, y: 0 },
    { id: 'n-sam', type: 'note', text: 'Budget', x: 0, y: 500, by: 'Sam Ortiz' },
    { id: 'l-1', type: 'link', url: 'https://example.com/launch-plan', x: 700, y: 400 },
    { id: 'a-1', type: 'arrow', from: 'n-in1', to: 'n-in2' },
  ];
  const ids = (q) => find(items, q).map((i) => i.id);
  // The section first, what it holds next to it (a pin with what it is on), then on down the board.
  assert.deepEqual(ids('launch plan'), ['n-in1', 'pin-1', 'n-in2', 'n-right', 'l-1']);
  assert.deepEqual(ids('cafe'), ['n-in2'], 'accents and case do not matter');
  assert.deepEqual(ids('plan'), ['s-plan', 'n-in1', 'pin-1', 'n-in2', 'n-right', 'l-1']);
  // A name finds what that person wrote, after what has the word itself.
  assert.deepEqual(ids('sam'), ['n-in1', 'n-sam']);
  assert.deepEqual(ids('sam budget'), ['n-sam']);
  assert.deepEqual(ids('   '), []);
  assert.deepEqual(ids('nothing like this'), []);
});

test('an agent can find things by their words', async (t) => {
  const { board, agent } = await site(t);
  await board.apply([
    { op: 'put', item: { id: 'sec-1', type: 'section', text: 'Ideas', x: 0, y: 0, w: 600, h: 300 } },
    note('note-1', 'Launch in May', { x: 24, y: 80, in: 'sec-1' }),
    note('note-2', 'Hire a designer', { x: 0, y: 500 }),
  ]);
  assert.equal(await agent('/find?q=may+launch'), '1 thing matches "may launch":\nnote-1  note  Launch in May\n  in section sec-1  Ideas\n');
  assert.equal(await agent('/find?q=budget'), 'Nothing on the board matches "budget".\n');
  assert.match(await agent('/find'), /find needs some words/);
  assert.match(await agent(''), /find\?q=/);
});

test("a person can undo an agent's change, and do it again", async (t) => {
  const { board, agent, post, base, app } = await site(t);
  await board.apply([
    { op: 'put', item: { id: 'sec-1', type: 'section', text: 'Questions', x: 0, y: 0, w: 320, h: 200 } },
    note('note-1', 'What next?', { x: 24, y: 56, open: true, in: 'sec-1', by: 'Ana' }),
  ]);
  const before = JSON.stringify(board.all());
  const id = (await agent('/reply/note-1', 'Ship it')).split(' ')[0];
  assert.equal(board.items.get(id).re, 'note-1', 'an answer says what it answers');
  const history = await (await fetch(`${app.address}${base}/history`)).json();
  assert.equal(history.changes[0].what, 'replied to "What next?"');
  assert.equal(history.changes[0].who, 'Agent');

  const undo = (change) => post(`${base}/undo`, { id: change }).then((r) => r.json());
  assert.deepEqual(await undo(history.changes[0].id), { kept: [] });
  assert.equal(JSON.stringify(board.all().map(({ updatedAt, ...i }) => i)), JSON.stringify(JSON.parse(before).map(({ updatedAt, ...i }) => i)), 'the board is as it was');
  assert.equal(board.history().changes[0].undone, true);
  assert.match((await undo(history.changes[0].id)).error, /undone already/);

  await post(`${base}/redo`, { id: history.changes[0].id });
  assert.equal(board.items.get(id).text, 'Ship it');
  assert.equal(board.items.get('note-1').open, undefined);

  // People's own changes are not in it: they undo those on their page.
  await board.apply([{ op: 'patch', id: 'note-1', set: { x: 30 } }]);
  assert.equal(board.history().changes.length, 1);
});

test('undoing an agent leaves alone what people changed since', async (t) => {
  const { board, agent, post, base } = await site(t);
  await board.apply([note('note-1', 'Draft', { by: 'Ana' })]);
  await agent('/edit/note-1', 'Better draft');
  const added = (await agent('/add?at=0,400', 'An idea')).split(' ')[0];
  const commented = (await agent('/add?at=400,400', 'Another idea')).split(' ')[0];
  // Since then: Ana moved her note, rewrote the first idea and commented on the second.
  await board.apply([
    { op: 'patch', id: 'note-1', set: { x: 99 } },
    { op: 'patch', id: added, set: { text: 'An idea, made better by Ana' } },
    { op: 'put', item: { id: 'pin-1', type: 'pin', on: commented, text: 'Yes!', x: 410, y: 410, open: true } },
  ]);
  const [third, second, first] = board.history().changes;
  const undo = (change) => post(`${base}/undo`, { id: change.id }).then((r) => r.json());

  assert.deepEqual(await undo(first), { kept: [] });
  assert.deepEqual([board.items.get('note-1').text, board.items.get('note-1').x], ['Draft', 99], 'the words go back, the move stays');
  assert.deepEqual(await undo(second), { kept: ['"An idea, made better by Ana", which was changed since'] });
  assert.ok(board.items.has(added));
  assert.deepEqual(await undo(third), { kept: ['"Another idea", which has had things added to it since'] });
  assert.ok(board.items.has(commented));
});

test('a thread is settled with its answers and comments, and comes back where it was', async (t) => {
  const { board, agent, post, base, app, data, id: boardId } = await site(t);
  await board.apply([
    { op: 'put', item: { id: 'sec-1', type: 'section', text: 'Questions', x: 0, y: 0, w: 640, h: 200 } },
    note('note-1', 'Which logo?', { x: 24, y: 56, open: true, in: 'sec-1', by: 'Ana' }),
    note('note-2', 'Unrelated', { x: 24, y: 900 }),
    { op: 'put', item: { id: 'pin-1', type: 'pin', text: 'The blue one?', x: 300, y: 900, open: true } },
  ]);
  const answer = (await agent('/reply/note-1', 'The round one')).split(' ')[0];
  const pinAnswer = (await agent('/reply/pin-1', 'Agreed, blue')).split(' ')[0];
  await board.apply([{ op: 'put', item: { id: 'pin-2', type: 'pin', on: 'note-1', text: 'Done, thanks', x: 30, y: 60 } }]);
  const shape = (id) => { const { updatedAt, ...i } = board.items.get(id); return i; };
  const was = ['note-1', answer, 'pin-2', 'sec-1'].map(shape);

  const { settled } = await (await post(`${base}/settle`, { ids: ['note-1'], by: 'Ana' })).json();
  for (const gone of ['note-1', answer, 'pin-2']) assert.ok(!board.items.has(gone), `${gone} is put away`);
  assert.ok(!board.all().some((i) => i.type === 'arrow'), 'with the arrow to its answer');
  assert.ok(board.items.has('note-2') && board.items.has('sec-1'));
  const [thread] = board.history().settled;
  assert.deepEqual([thread.id, thread.title, thread.by, thread.items.length], [settled, 'Which logo?', 'Ana', 4]);
  assert.match(await agent('/settled'), /Which logo\?  \[settled .* by Ana\]\n {2}.*note-1 {2}note {2}Which logo\?/);

  // The same board after a restart still has it.
  await app.boards.flush();
  const again = await new Boards(data).open(boardId);
  assert.equal(again.settled[0].title, 'Which logo?');

  await post(`${base}/restore`, { id: settled });
  assert.deepEqual(['note-1', answer, 'pin-2', 'sec-1'].map(shape), was, 'back where it was');
  assert.ok(board.all().some((i) => i.type === 'arrow' && i.from === 'note-1' && i.to === answer));
  assert.equal(board.history().settled.length, 0);

  // An agent can settle a comment and its answer, which said what it answered.
  assert.match(await agent('/settle/pin-1', ''), /"The blue one\?" settled, with 1 thing.*unsettle\//);
  assert.ok(!board.items.has(pinAnswer));
});

test('an agent can bring back a settled thread, likes and locks too', async (t) => {
  const { board, agent, post, base } = await site(t);
  await board.apply([
    note('note-1', 'Logo A', { x: 0, y: 0, mark: 'lock' }),
    note('note-2', 'Logo B', { x: 300, y: 0, mark: 'like' }),
    { op: 'put', item: { id: 'arrow-1', type: 'arrow', from: 'note-1', to: 'note-2' } },
  ]);
  const shape = (id) => { const { updatedAt, ...i } = board.items.get(id); return i; };
  const was = ['note-1', 'note-2', 'arrow-1'].map(shape);
  await agent('/settle/note-1', '');
  await agent('/settle/note-2', '');
  assert.equal(board.all().length, 0, 'both went, with the arrow between them');
  const [second, first] = board.history().settled;
  assert.match(await agent('/settled'), new RegExp(`^${second.id}  Logo B  \\[settled[^]*\n\n${first.id}  Logo A  \\[settled`));

  // By the ID of what was settled, the one an agent is likely to have.
  assert.equal(await agent('/unsettle/note-2', ''), '"Logo B" is back where it was: note-2.\n');
  assert.equal(await agent(`/unsettle/${first.id}`, ''), '"Logo A" is back where it was: note-1.\n');
  assert.deepEqual(['note-1', 'note-2', 'arrow-1'].map(shape), was, 'locked and liked, with the arrow between them');
  assert.equal(board.history().settled.length, 0);
  assert.equal(await agent('/unsettle/note-1', ''), 'note-1 is on the board already.\n');
  assert.match(await agent('/unsettle/nope', ''), /nothing settled has the id nope/);
  assert.equal((await post(`${base}/agent/unsettle/nope`, '')).status, 404);
});

test('an agent can see what settle would take, and why, before taking it', async (t) => {
  const { board, agent } = await site(t);
  await board.apply([
    { op: 'put', item: { id: 'sec-1', type: 'section', text: 'Findings', x: 600, y: 0, w: 640, h: 300 } },
    note('note-1', 'Which logo?', { x: 0, y: 0, open: true }),
    note('note-2', 'Unrelated', { x: 0, y: 600 }),
    { op: 'put', item: { id: 'pin-1', type: 'pin', on: 'note-1', text: 'Soon please', x: 10, y: 10 } },
  ]);
  const answer = (await agent('/reply/note-1', 'The round one')).split(' ')[0];
  const finding = (await agent('/add?from=note-1&in=sec-1', 'Round logos tested better')).split(' ')[0];
  const nearby = (await agent('/add?from=note-1', 'More on logos tomorrow')).split(' ')[0];
  const before = JSON.stringify(board.all());

  const out = await agent('/settle/note-1?dry=1'); // a plain GET is fine, since it changes nothing
  assert.match(out, /^Settling note-1 would put away 4 things and 3 arrows:\n/);
  assert.match(out, /note-1 {2}note {2}Which logo\?.*\n {6}what you named\n/);
  assert.match(out, /pin-1 {2}pin on note-1 .*\n {6}a comment on note-1\n/);
  assert.match(out, new RegExp(`${answer} .*\\n {6}an answer to note-1\\n`));
  assert.match(out, new RegExp(`${nearby} .*\\n {6}an agent's note that an arrow from note-1 leads to\\n`));
  assert.doesNotMatch(out, new RegExp(`note-2|Findings|${finding} `), 'what is filed in another section stays');
  assert.match(out, /Nothing has changed\. To settle it: curl -s -X POST ".*\/agent\/settle\/note-1"\n$/);
  assert.equal(JSON.stringify(board.all()), before, 'nothing changed');
  assert.equal(board.settled.length, 0);
  assert.match(await agent('/settle/note-1?dry=1', ''), /would put away 4 things/, 'as a POST too');
  assert.match(await agent('/settle/note-1'), /changes the board, so send it as a POST/, 'only a dry run is a GET');

  // Settled, the finding stays in its section. The arrow to it goes, and comes back with the thread.
  await agent('/settle/note-1', '');
  assert.equal(board.items.get(finding).in, 'sec-1');
  assert.ok(!board.all().some((i) => i.type === 'arrow'));
  await agent('/unsettle/note-1', '');
  assert.ok(board.all().some((i) => i.type === 'arrow' && i.from === 'note-1' && i.to === finding));
});

test('an agent can change a caption on its own, or take it away', async (t) => {
  const { board, agent } = await site(t);
  const pic = (await agent('/add?caption=Option+A', PNG)).split(' ')[0];
  const link = (await agent('/add', 'https://example.com/notes')).split(' ')[0];
  await board.apply([note('note-1', 'Plain words', { x: 0, y: 600 })]);
  const before = board.items.get(pic);

  assert.equal(await agent(`/edit/${pic}?caption=Option+B`, ''), `${pic} changed.\n`);
  assert.deepEqual([board.items.get(pic).text, board.items.get(pic).asset, board.items.get(pic).x], ['Option B', before.asset, before.x], 'only the caption');
  assert.equal(board.history().changes[0].what, 'recaptioned "Option A"');
  await agent(`/edit/${pic}`, 'Option C'); // new text as the body does the same
  assert.equal(board.items.get(pic).text, 'Option C');
  await agent(`/edit/${pic}?caption=`, '');
  assert.equal(board.items.get(pic).text, undefined, 'caption= with nothing takes it away');
  assert.equal(board.history().changes[0].what, 'took the caption off "Option C"');

  // With a new file, in one go.
  await agent(`/edit/${pic}?caption=Option+D`, Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>`));
  assert.equal(board.items.get(pic).text, 'Option D');
  assert.notEqual(board.items.get(pic).asset, before.asset);
  await agent(`/edit/${link}?caption=Meeting+notes`, '');
  assert.equal(board.items.get(link).text, 'Meeting notes');

  assert.match(await agent('/edit/note-1?caption=Nope', ''), /note-1 is a note, which has no caption\. Send its new text as the body/);
  assert.match(await agent(`/edit/${pic}?caption=One`, 'Two'), /give the new caption once/);
  await board.apply([{ op: 'patch', id: pic, set: { mark: 'lock' } }]);
  assert.match(await agent(`/edit/${pic}?caption=Locked`, ''), /is locked in/);
  assert.equal(board.items.get(pic).text, 'Option D');
  assert.match(await agent(''), /edit\/ID\?caption=/, 'the guide says so');
});

test('a locked-in picture keeps its file and caption, and agents can still move it', async (t) => {
  const { board, agent } = await site(t);
  const pic = (await agent('/add?caption=Home+screen', PNG)).split(' ')[0];
  await board.apply([{ op: 'patch', id: pic, set: { mark: 'lock' } }]);
  const before = JSON.stringify(board.items.get(pic));
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"/>');
  for (const [step, body] of [[`/edit/${pic}`, svg], [`/edit/${pic}?locked=1`, svg], [`/edit/${pic}?caption=New`, ''], [`/edit/${pic}?at=500,500`, 'New caption']]) {
    assert.match(await agent(step, body), /is locked in\. Ask the person to unlock it/, step);
  }
  assert.match(await agent(`/rm/${pic}`, ''), /is locked in/);
  assert.equal(JSON.stringify(board.items.get(pic)), before);

  // But an agent can move it, to organize the board.
  assert.equal(await agent(`/edit/${pic}?at=500,500`, ''), `${pic} changed.\n`);
  const moved = board.items.get(pic);
  assert.deepEqual([moved.x, moved.y, moved.mark, moved.text, moved.asset], [500, 500, 'lock', 'Home screen', JSON.parse(before).asset]);
});

test('moving a picture, sound or link keeps its caption', async (t) => {
  const { board, agent } = await site(t);
  const pic = (await agent('/add?caption=Option+1', PNG)).split(' ')[0];
  const link = (await agent('/add?caption=Notes', 'https://example.com/notes')).split(' ')[0];
  const sec = (await agent('/add?section=1', 'Outfits')).split(' ')[0];
  const captions = () => [board.items.get(pic).text, board.items.get(link).text];
  for (const step of [`/edit/${pic}?in=${sec}`, `/edit/${link}?in=${sec}`, `/tidy/${sec}`, `/edit/${pic}?in=none`, `/edit/${link}?at=900,900`]) {
    await agent(step, '');
    assert.deepEqual(captions(), ['Option 1', 'Notes'], `after ${step}`);
  }
  assert.match(board.history().changes[0].what, /^moved "Notes"/, 'a move is called a move');
});

test('pages are told which agents are here, working or watching', async (t) => {
  const { board, agent } = await site(t);
  board.quietFor = 10;
  const told = [];
  board.watchers.add((event, data) => { if (event === 'agents') told.push(data); });
  assert.deepEqual(board.agentsNow(), []);

  await agent('/ls?as=Claude');
  assert.deepEqual(board.agentsNow().map(({ name, watching }) => [name, watching]), [['Claude', false]]);
  assert.ok(board.agentsNow()[0].ago < 1000);
  await agent('/ls?as=Claude');
  assert.equal(told.length, 1, 'only a change the page would show is told');

  const watch = agent('/inbox?wait=1&as=Claude');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(board.agentsNow()[0].watching, true);
  await board.apply([note('note-1', 'A question', { open: true })]);
  await watch;
  assert.equal(board.agentsNow()[0].watching, false, 'the watch ended');
  assert.equal(told.length, 3);

  await agent('/ls'); // no name
  assert.deepEqual(board.agentsNow().map((a) => a.name), ['Claude', 'Agent']);
});
