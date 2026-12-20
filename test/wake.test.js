import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { Boards } from '../src/boards.js';
import { serve } from '../src/server.js';

const note = (id, fields) => ({ op: 'put', item: { id, type: 'note', x: 0, y: 0, text: 'Private feedback', ...fields } });
const patch = (id, set) => ({ op: 'patch', id, set });

async function setup(t, redirect = false) {
  const received = [];
  const listener = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push({ method: req.method, path: req.url, body });
    if (redirect) res.writeHead(307, { location: '/other-chat' }).end();
    else res.writeHead(204).end();
    listener.emit('delivered');
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => listener.close());
  const data = await mkdtemp(join(tmpdir(), 'hypercanvas-wake-'));
  const boards = new Boards(data);
  const board = await boards.create('Private board'), other = await boards.create('Other');
  await board.apply([note('old-1', { open: true })]);
  const wake = JSON.stringify({ [board.id]: `http://127.0.0.1:${listener.address().port}/chat-a` });
  let app = await serve({ data, port: 0, wake });
  t.after(() => app.close());
  const live = await app.boards.open(board.id);
  live.quietFor = 60;
  const base = `${app.address}/b/${board.id}`;
  const send = async (ops, id = board.id) => {
    const r = await fetch(`${app.address}/b/${id}/ops`, { method: 'POST', body: JSON.stringify({ ops }) });
    assert.equal(r.status, 200, await r.text());
  };
  const next = () => once(listener, 'delivered', { signal: AbortSignal.timeout(2000) });
  const restart = async () => {
    await app.close();
    app = await serve({ data, port: 0, wake });
    return `${app.address}/b/${board.id}`;
  };
  return { received, send, next, base, other: await app.boards.open(other.id), live, restart };
}

async function notifications(base, action) {
  const response = await fetch(base + '/notifications', action && { method: 'POST', body: JSON.stringify({ action }) });
  assert.equal(response.status, 200);
  return response.json();
}

test('pause catches a scheduled wake, keeps the whole batch through restart and resumes once', async (t) => {
  const { received, send, next, base, live, other, restart } = await setup(t);
  live.quietFor = 250;
  await send([note('ask-1', { open: true })]);
  await notifications(base, 'indefinite');
  await send([note('pin-1', { type: 'pin', open: true, on: 'ask-1' })]);
  await send(['like', 'no', 'lock'].map((mark) => note('mark-' + mark, { fresh: true, mark })));
  await pause(300);
  assert.equal(received.length, 0);
  assert.equal(other.notifications.until, 0);
  const url = await restart();
  assert.deepEqual(await notifications(url), { until: -1, pending: true, ready: true });
  const delivered = next();
  const results = await Promise.all([notifications(url, 'resume'), notifications(url, 'resume')]);
  assert.equal(results.filter((r) => r.sent).length, 1);
  await delivered;
  const inbox = await (await fetch(url + '/agent/inbox')).text();
  for (const id of ['ask-1', 'pin-1', 'mark-like', 'mark-no', 'mark-lock']) assert.ok(inbox.includes(id));
  await pause(120);
  assert.equal(received.length, 1);
});

test('send now stays paused, skips unchanged marks and releases only new feedback on resume', async (t) => {
  const { received, send, next, base } = await setup(t);
  const { until } = await notifications(base, '1h');
  assert.ok(Math.abs(until - Date.now() - 3600000) < 2000);
  await send([note('note-1', { fresh: true, mark: 'like' })]);
  const first = next();
  assert.equal((await notifications(base, 'send')).sent, true);
  await first;
  await send([patch('note-1', { x: 30, fresh: true, mark: 'like' })]);
  assert.deepEqual(await notifications(base, 'send'), { sent: false, pending: false, ready: true, until });
  await send([note('note-2', { open: true })]);
  await pause(130);
  assert.equal(received.length, 1);
  const second = next();
  await notifications(base, 'resume');
  await second;
  assert.equal(received.length, 2);
  assert.notEqual(received[0].body, received[1].body);
});

test('manual inbox access and withdrawn feedback cancel pending alerts while paused', async (t) => {
  const { received, send, base } = await setup(t);
  await notifications(base, 'indefinite');
  await send([note('note-1', { open: true })]);
  assert.match(await (await fetch(base + '/agent/inbox')).text(), /note-1/);
  await send([patch('note-1', { fresh: true, mark: 'like' })]);
  await send([patch('note-1', { fresh: null, mark: null })]);
  assert.equal((await notifications(base, 'resume')).sent, false);
  await pause(120);
  assert.equal(received.length, 0);
  assert.match(await (await fetch(base + '/agent/inbox')).text(), /note-1/);
});

test('an open inbox watch waits through a pause and takes the batch without a second local POST', async (t) => {
  const { received, send, base, live } = await setup(t);
  await notifications(base, 'indefinite');
  let returned = false;
  const watch = fetch(base + '/agent/inbox?wait=1&as=Fixture', { signal: AbortSignal.timeout(3000) })
    .then((r) => r.text()).then((text) => { returned = true; return text; });
  await send([note('ask-1', { open: true })]);
  await pause(150);
  assert.equal(live.notifications.waiters.size, 1);
  assert.equal(returned, false);
  await notifications(base, 'send');
  assert.match(await watch, /ask-1/);
  assert.equal((await notifications(base, 'resume')).sent, false);
  await pause(120);
  assert.equal(received.length, 0);
});

test('a board without a listener keeps a batch for the next watch and never wakes twice', async (t) => {
  const { send, other, base } = await setup(t);
  const url = base.slice(0, base.lastIndexOf('/') + 1) + other.id;
  other.quietFor = 30;
  await notifications(url, 'indefinite');
  await send([note('ask-1', { open: true })], other.id);
  assert.deepEqual(await notifications(url, 'send'), { until: -1, pending: true, ready: false, sent: false });
  await notifications(url, 'resume');
  const watch = () => fetch(url + '/agent/inbox?wait=1', { signal: AbortSignal.timeout(2000) }).then((r) => r.text());
  assert.match(await watch(), /ask-1/);
  const second = watch();
  await pause(100);
  assert.equal(other.notifications.waiters.size, 1);
  await send([note('ask-2', { open: true })], other.id);
  const text = await second;
  assert.match(text, /ask-1/);
  assert.match(text, /ask-2/);
});

test('timed pauses expire once, including a deadline that passes while the server is offline', async (t) => {
  const { received, send, next, base, live, restart } = await setup(t);
  const { until } = await notifications(base, '15m');
  assert.ok(Math.abs(until - Date.now() - 900000) < 2000);
  await send([note('ask-1', { open: true })]);
  const first = next();
  live.notifications.until = Date.now() + 40;
  live.notifications.scheduleResume();
  await first;
  assert.equal((await notifications(base)).until, 0);
  await notifications(base, '1h');
  await send([note('ask-2', { open: true })]);
  live.notifications.until = Date.now() - 1;
  await live.save();
  const second = next();
  const url = await restart();
  await second;
  assert.equal((await notifications(url)).until, 0);
  await pause(120);
  assert.equal(received.length, 2);
});

test('each kind of new feedback wakes a paired listener with only a unique event ID', async (t) => {
  const { received, send, next, live } = await setup(t);
  for (const op of [
    note('ask-1', { open: true }), note('pin-1', { type: 'pin', open: true, on: 'ask-1' }),
    ...['like', 'no', 'lock'].map((mark) => patch('ask-1', { mark, fresh: true })),
  ]) {
    const delivered = next();
    await send([op]);
    await delivered;
  }
  assert.equal(received.length, 5);
  const ids = new Set();
  for (const { method, path, body } of received) {
    assert.equal(method, 'POST');
    assert.equal(path, '/chat-a');
    assert.match(body, /^\{"id":"[a-f0-9-]{36}"\}$/);
    ids.add(JSON.parse(body).id);
  }
  assert.equal(ids.size, 5);
  assert.equal(live.inboxShownAt, 0);
  assert.equal(live.items.get('ask-1').fresh, true);
});

test('wake batches rapid changes and skips old, repeated, withdrawn and already read feedback', async (t) => {
  const { received, send, next, base, other, live } = await setup(t);
  assert.equal(other.wake, undefined);
  await send([note('ask-2', { open: true })], other.id);
  await send([note('note-1'), patch('old-1', { x: 100 })]);
  await send([patch('note-1', { open: true })]);
  await send([patch('note-1', { open: null })]);
  await pause(120);
  assert.equal(received.length, 0);

  const delivered = next();
  await send([patch('note-1', { open: true })]);
  await send([patch('old-1', { text: 'Updated question' }), patch('note-1', { mark: 'like', fresh: true })]);
  await delivered;
  await send([patch('note-1', { open: true, mark: 'like', fresh: true, x: 200 })]);
  await pause(120);
  assert.equal(received.length, 1);
  await send([patch('old-1', { text: 'Read this now' })]);
  assert.match(await (await fetch(base + '/agent/inbox')).text(), /Read this now/);
  await pause(120);
  assert.equal(received.length, 1);
  assert.equal(live.items.get('note-1').open, true);
});

test('a failed delivery leaves feedback available and never follows redirects or retries', async (t) => {
  const { received, send, next, base } = await setup(t, true);
  const warn = t.mock.method(console, 'warn', () => {});
  const delivered = next();
  await send([note('ask-3', { open: true })]);
  await delivered;
  await pause(120);
  assert.equal(warn.mock.callCount(), 1);
  assert.deepEqual(received.map((r) => r.path), ['/chat-a']);
  assert.match(await (await fetch(base + '/agent/inbox')).text(), /ask-3/);
  const guide = await (await fetch(base + '/agent')).text();
  assert.match(guide, /Local wake events are enabled/);
  assert.doesNotMatch(guide, /chat-a/);
  await notifications(base, 'indefinite');
  await send([note('ask-4', { open: true })]);
  const result = await notifications(base, 'send');
  assert.equal(result.failed, true);
  assert.equal(result.sent, false);
  assert.equal(result.until, -1);
  assert.match(await (await fetch(base + '/agent/inbox')).text(), /ask-4/);
});

test('wake rejects remote destinations and malformed configuration', async () => {
  const data = await mkdtemp(join(tmpdir(), 'hypercanvas-wake-'));
  for (const wake of ['invalid', '{"board":"http://example.com/"}', '{"board":"http://127.0.0.1@other.test/"}']) {
    await assert.rejects(serve({ data, port: 0, wake }), /HYPERCANVAS_WAKE/);
  }
});
