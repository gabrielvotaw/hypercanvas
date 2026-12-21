// One authenticated app server and one Desktop profile per hypercanvas instance.
// Each board gets its own RPC connection, so IDs, subscriptions and approvals
// belong to that board. Desktop uses the same loopback relay for every chat.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough, Writable } from 'node:stream';
import WebSocket, { WebSocketServer } from 'ws';

export async function sharedServer(pool, thread, exe, args, env, desktopExe, launch = spawn) {
  if (!thread) throw Error('Missing conversation');
  if (!pool.current) {
    const host = { boards: new Map() };
    pool.current = host;
    host.ready = startHost(host, exe, args, env, desktopExe, launch, () => {
      if (pool.current === host) pool.current = null;
    });
  }
  const host = pool.current;
  if (host.boards.has(thread)) throw Object.assign(Error('Conversation already paired'), { code: 'PAIRED' });
  const board = new EventEmitter();
  host.boards.set(thread, board);
  let channel;
  board.kill = () => {
    if (host.boards.get(thread) !== board) return;
    host.boards.delete(thread);
    board.cancel?.();
    channel?.terminate();
    if (!host.boards.size) host.close();
  };
  try {
    const { peer, open } = await host.ready;
    channel = peer();
    await once(channel, 'open');
    board.stdout = new PassThrough();
    board.stdin = new Writable({ write(chunk, encoding, done) {
      channel.send(chunk.toString().trimEnd(), done);
    } });
    channel.on('message', raw => board.stdout.write(raw.toString() + '\n'));
    channel.on('close', () => {
      board.stdout.end();
      if (host.boards.get(thread) === board) {
        board.kill();
        board.emit('exit');
      }
    });
    board.open = (id, onExit) => {
      if (id !== thread) throw Error('Unexpected conversation');
      board.onExit = onExit;
      return open(thread, board);
    };
    return board;
  } catch (error) {
    board.kill();
    throw error;
  }
}

async function startHost(host, exe, args, env, desktopExe, launch, retire) {
  const token = randomBytes(32).toString('hex');
  const verifier = createHash('sha256').update(token).digest('hex');
  let proc, relay, closed = false, desktop;
  host.close = () => {
    if (closed) return;
    closed = true;
    retire();
    for (const board of host.boards.values()) board.cancel?.();
    for (const socket of relay?.clients || []) socket.terminate();
    relay?.close();
    proc?.kill();
  };
  try {
    proc = launch(exe, [...args, '--listen', 'ws://127.0.0.1:0', '--ws-auth', 'capability-token',
      '--ws-token-sha256', verifier], { env, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    const address = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('Server startup timeout')), 10000);
      const fail = () => { clearTimeout(timeout); reject(Error('Server exited')); };
      proc.once('error', fail);
      proc.once('exit', fail);
      createInterface({ input: proc.stderr }).on('line', line => {
        const match = line.match(/listening on:\s*(ws:\/\/127\.0\.0\.1:\d+)/);
        if (match) { clearTimeout(timeout); resolve(match[1]); }
      });
    });
    proc.once('exit', host.close);
    function peer() {
      if (closed) throw Error('Server closed');
      const ws = new WebSocket(address, { headers: { Authorization: 'Bearer ' + token },
        handshakeTimeout: 8000, perMessageDeflate: false });
      ws.on('error', () => ws.terminate());
      return ws;
    }

    const path = '/' + randomBytes(32).toString('hex');
    const base = await mkdtemp(join(tmpdir(), 'hypercanvas-desktop-'));
    const profile = join(base, 'profile');
    if (closed) throw Error('Server closed');
    relay = new WebSocketServer({ host: '127.0.0.1', port: 0, path, perMessageDeflate: false,
      verifyClient: ({ req }) => !req.headers.origin && req.url === path });
    await once(relay, 'listening');
    relay.on('connection', socket => {
      if (closed) return socket.terminate();
      const upstream = peer();
      const resumes = new Map();
      socket.pause();
      socket.on('error', () => socket.terminate());
      socket.on('close', () => upstream.terminate());
      upstream.on('close', () => socket.terminate());
      upstream.on('open', () => socket.resume());
      socket.on('message', raw => {
        let request;
        try { request = JSON.parse(raw); } catch { return socket.terminate(); }
        if (request?.method === 'thread/resume') {
          const board = host.boards.get(request.params?.threadId);
          if (board?.resumed) resumes.set(request.id, board.resumed);
        }
        if (upstream.readyState === WebSocket.OPEN) upstream.send(raw.toString());
      });
      upstream.on('message', raw => {
        let msg;
        try { msg = JSON.parse(raw); } catch { return socket.terminate(); }
        if (socket.readyState !== WebSocket.OPEN) return;
        socket.send(raw.toString());
        if (msg && !msg.method && resumes.has(msg.id)) {
          resumes.get(msg.id)(msg.result?.thread?.id);
          resumes.delete(msg.id);
        }
      });
    });
    const url = 'ws://127.0.0.1:' + relay.address().port + path;
    const options = { cwd: base, stdio: 'ignore', windowsHide: false, env: { ...env,
      CODEX_HOME: join(base, 'home'), CODEX_ELECTRON_USER_DATA_PATH: profile, CODEX_APP_SERVER_WS_URL: url } };
    let opening = Promise.resolve();
    function open(thread, board) {
      // Serialize navigation, never turns. Electron forwards later deep links
      // to the existing profile and the secondary launcher exits immediately.
      const next = opening.then(() => new Promise((resolve, reject) => {
        if (closed || host.boards.get(thread) !== board || host.exited) return reject(Error('Server closed'));
        const timer = setTimeout(() => finish(Error('Desktop did not open the conversation')), 30000);
        function finish(error) {
          clearTimeout(timer);
          delete board.cancel;
          delete board.resumed;
          if (error) reject(error);
          else resolve();
        }
        board.cancel = () => finish(Error('Desktop closed'));
        board.resumed = id => finish(id === thread ? null : Error('Desktop could not resume the conversation'));
        let child;
        try {
          child = launch(desktopExe, ['--user-data-dir=' + profile, 'codex://threads/' + thread], options);
          child.unref?.();
        } catch (error) { return finish(error); }
        if (desktop) {
          child.once('error', finish);
          child.once('exit', code => { if (code) finish(Error('Desktop navigation failed')); });
          return;
        }
        desktop = child;
        const ended = () => {
          if (closed || host.exited) return;
          host.exited = true;
          retire();
          // Let in-flight turns finish even if Desktop is closed.
          for (const client of [...host.boards.values()]) {
            client.cancel?.();
            client.onExit?.();
          }
        };
        desktop.once('error', ended);
        desktop.once('exit', ended);
      }));
      opening = next.catch(() => {});
      return next;
    }
    return { peer, open };
  } catch (error) { host.close(); throw error; }
}
