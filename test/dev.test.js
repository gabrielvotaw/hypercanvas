import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { watchServer } from '../dev/watch.js';
import { serve } from '../src/server.js';
import { LocalAgent } from '../src/local-agent.js';

test('development reload batches edits, waits for turns and survives syntax errors', async t => {
  const changes = new Map(), closed = [], errors = [];
  let busy = true, loads = 0;
  const dev = watchServer((url, listener) => {
    changes.set(url.href, name => listener('change', name));
    return { close() { changes.delete(url.href); } };
  }, async () => {
    if (++loads === 3) throw SyntaxError('test edit');
    return () => ({
      get agentBusy() { return busy; },
      close(options) { closed.push(options?.preserveShared); },
    });
  }, 5, { log() {}, error(_, error) { errors.push(error); } });
  t.after(dev.stop);
  const [root, src, browser] = changes.values();
  root('data');
  browser('style.css');
  await wait(30);
  assert.equal(loads, 1);
  src('agent.js');
  browser('sections.js');
  await wait(30);
  assert.equal(loads, 1);
  busy = false;
  await wait(30);
  assert.deepEqual(closed, [true]);
  root('server.js');
  await wait(30);
  assert.equal(loads, 3);
  assert.equal(errors[0].message, 'test edit');
  assert.deepEqual(closed, [true]);
  dev.reload();
  await wait(30);
  await dev.stop();
  assert.deepEqual(closed, [true, true, undefined]);
  assert.equal(changes.size, 0);
});

test('idle Desktop stays connected across server reload with pending feedback', async t => {
  const data = await mkdtemp(join(tmpdir(), 'hypercanvas-reload-'));
  const sessions = new Map();
  const options = { data, port: 0, sessions, localCodex: true };
  let app = await serve(options);
  t.after(async () => {
    await app.close();
    await rm(data, { recursive: true, force: true });
  });
  options.port = Number(new URL(app.address).port);
  const board = await app.boards.create('Test');
  const client = new LocalAgent(board, `http://127.0.0.1:${options.port}/b/${board.id}`);
  let closes = 0, wakes = 0;
  client.client = { sessionId: 'first-session', close() { closes++; } };
  client.shared = true;
  client.wake = async () => { wakes++; return true; };
  client.listen();
  sessions.set(board.id, client);
  client.set('working');
  assert.equal(app.agentBusy, true);
  client.set('connected');
  assert.equal(app.agentBusy, false);
  board.notifications.questions.add('pending');
  await board.notifications.control('indefinite');
  await app.close({ preserveShared: true });
  app = await serve(options);
  assert.equal(closes, 0);
  assert.equal(sessions.get(board.id), client);
  assert.notEqual(client.board, board);
  assert.equal(client.board, await app.boards.open(board.id));
  const other = await app.boards.create('Another board');
  const request = async (id, session) => (await fetch(app.address + '/b/' + id + '/agent/ls', {
    headers: session ? { 'x-hypercanvas-session': session } : {},
  })).status;
  assert.equal(await request(board.id, 'first-session'), 200);
  assert.equal(await request(other.id, 'first-session'), 403);
  const origin = app.address;
  const response = await fetch(origin + '/b/' + other.id + '/codex', {
    method: 'POST', headers: { origin },
    body: JSON.stringify({ key: app.startLink.split('/').pop(), action: 'status' }),
  });
  assert.equal(response.status, 200);
  assert.equal(sessions.get(other.id).desktopPool, client.desktopPool);
  assert.equal(client.board.notifications.pending, true);
  assert.equal(wakes, 0);
  await client.board.notifications.control('resume');
  assert.equal(wakes, 1);
  await client.request({ action: 'disconnect' });
  assert.equal(await request(board.id, 'first-session'), 403);
  assert.equal(await request(board.id), 200);
  await app.close();
  assert.equal(closes, 1);
  assert.equal(sessions.size, 0);
});
