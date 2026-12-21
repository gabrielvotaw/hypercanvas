import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { rm } from 'node:fs/promises';
import { protocol } from '../src/codex.js';

// ws is optional for installations that only use the board.
const ws = await import('ws').catch(error => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
});
test('two chats share a Desktop profile and keep independent RPC channels', { skip: !ws, timeout: 8000 }, async t => {
  const { sharedServer } = await import('../src/shared-codex.js');
  const upstream = new ws.WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(upstream, 'listening');
  const pool = {}, profiles = [], exits = [];
  let desktop, socket, launches = 0, stops = 0, base;
  t.after(async () => {
    pool.current?.close();
    socket?.terminate();
    for (const client of upstream.clients) client.terminate();
    upstream.close();
    if (base) await rm(base, { recursive: true, force: true });
  });
  upstream.on('connection', client => {
    client.on('message', raw => {
      const { id, params } = JSON.parse(raw);
      if (id == null) return;
      const thread = params?.threadId;
      const result = thread === 'bad' ? {} : { thread: { id: thread } };
      client.send(JSON.stringify({ id, result }));
    });
  });

  function launch(exe, args, options) {
    const proc = new EventEmitter();
    if (exe === 'server') {
      launches++;
      proc.stderr = new PassThrough();
      proc.kill = () => { stops++; };
      proc.stderr.write('listening on: ws://127.0.0.1:' + upstream.address().port + '\n');
      return proc;
    }
    const threadId = args[1].split('/').at(-1);
    const url = options.env.CODEX_APP_SERVER_WS_URL;
    profiles.push([args[0], url]);
    const resume = () => socket.send(JSON.stringify({ id: profiles.length, method: 'thread/resume', params: { threadId } }));
    if (!desktop) {
      desktop = proc;
      base = options.cwd;
      socket = new ws.WebSocket(url);
      socket.once('open', resume);
    } else {
      // Electron's secondary process exits before the existing window navigates.
      queueMicrotask(() => { proc.emit('exit', 0); resume(); });
    }
    return proc;
  }

  async function connect(thread) {
    const child = await sharedServer(pool, thread, 'server', [], {}, 'desktop', launch);
    const client = protocol(child, () => {});
    await client.init();
    return client;
  }
  const [a, b] = await Promise.all([connect('a'), connect('b')]);
  assert.equal(launches, 1);
  await assert.rejects(connect('a'), { code: 'PAIRED' });
  await Promise.all([a.open('a', () => exits.push('a')), b.open('b', () => exits.push('b'))]);
  assert.equal(profiles.length, 2);
  assert.deepEqual(profiles[0], profiles[1]);
  assert.deepEqual(exits, []);
  const read = (c, threadId) => c.rpc('thread/read', { threadId }).then(r => r.thread.id);
  assert.deepEqual(await Promise.all([read(a, 'a'), read(b, 'b')]), ['a', 'b']);

  const bad = await connect('bad');
  await assert.rejects(bad.open('bad', () => {}), /could not resume/);
  bad.close();
  a.close();
  assert.equal(stops, 0);
  assert.equal(await read(b, 'b'), 'b');
  desktop.emit('exit', 0);
  assert.deepEqual(exits, ['b']);
  assert.equal(pool.current, null);
  b.close();
  assert.equal(stops, 1);
});
