// Both clients use one app server. The CLI accepts a bearer token, while
// Desktop accepts a URL, so adapt the two on loopback for this session only.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough, Writable } from 'node:stream';
import WebSocket, { WebSocketServer } from 'ws';

export async function sharedServer(exe, args, env, desktopExe) {
  const token = randomBytes(32).toString('hex');
  const verifier = createHash('sha256').update(token).digest('hex');
  const proc = spawn(exe, [...args, '--listen', 'ws://127.0.0.1:0', '--ws-auth', 'capability-token',
    '--ws-token-sha256', verifier], { env, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  let relay, channel, closed = false;
  function close() {
    if (closed) return;
    closed = true;
    for (const socket of relay?.clients || []) socket.terminate();
    relay?.close();
    channel?.terminate();
    proc.kill();
  }
  try {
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
    function peer() {
      const ws = new WebSocket(address, { headers: { Authorization: 'Bearer ' + token },
        handshakeTimeout: 8000, perMessageDeflate: false });
      ws.on('error', () => ws.terminate());
      return ws;
    }
    channel = peer();
    await once(channel, 'open');
    const stdout = new PassThrough();
    const stdin = new Writable({ write(chunk, encoding, done) { channel.send(chunk.toString().trimEnd(), done); } });
    channel.on('message', raw => stdout.write(raw.toString() + '\n'));
    channel.on('close', () => { stdout.end(); close(); });
    proc.once('exit', close);

    async function open(thread, onExit) {
      const path = '/' + randomBytes(32).toString('hex');
      const base = await mkdtemp(join(tmpdir(), 'hypercanvas-desktop-'));
      const profile = join(base, 'profile');
      if (closed) throw Error('Server closed');
      relay = new WebSocketServer({ host: '127.0.0.1', port: 0, path, perMessageDeflate: false,
        verifyClient: ({ req }) => !req.headers.origin && req.url === path });
      await once(relay, 'listening');
      if (closed) throw Error('Server closed');
      const url = 'ws://127.0.0.1:' + relay.address().port + path;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Desktop did not open the conversation')), 30000);
        relay.on('connection', socket => {
          const upstream = peer();
          const resumes = new Set();
          socket.pause();
          socket.on('error', () => socket.terminate());
          socket.on('close', () => upstream.terminate());
          upstream.on('close', () => socket.terminate());
          upstream.on('open', () => socket.resume());
          socket.on('message', raw => {
            let request;
            try { request = JSON.parse(raw); } catch { return socket.terminate(); }
            if (request?.method === 'thread/resume' && request.params?.threadId === thread) resumes.add(request.id);
            if (upstream.readyState === WebSocket.OPEN) upstream.send(raw.toString());
          });
          upstream.on('message', raw => {
            let msg;
            try { msg = JSON.parse(raw); } catch { return socket.terminate(); }
            if (socket.readyState !== WebSocket.OPEN) return;
            socket.send(raw.toString());
            if (msg && !msg.method && resumes.delete(msg.id)) {
              clearTimeout(timer);
              if (msg.result?.thread?.id === thread) resolve();
              else reject(Error('Desktop could not resume the conversation'));
            }
          });
        });
        const desktop = spawn(desktopExe, ['--user-data-dir=' + profile, 'codex://threads/' + thread], {
          cwd: base, stdio: 'ignore', windowsHide: false, env: { ...env, CODEX_HOME: join(base, 'home'),
            CODEX_ELECTRON_USER_DATA_PATH: profile, CODEX_APP_SERVER_WS_URL: url },
        });
        const ended = () => {
          clearTimeout(timer);
          reject(Error('Desktop exited'));
          if (!closed) onExit();
        };
        desktop.once('error', ended);
        desktop.once('exit', ended);
      });
    }
    return { stdout, stdin, once: proc.once.bind(proc), kill: close, open };
  } catch (error) { close(); throw error; }
}
