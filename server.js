import { spawn } from 'node:child_process';
import { serve } from './src/server.js';

// Hosts set PORT. Without it this is someone's own computer, so stay private to it.
const { PORT, HOST } = process.env;
// Existing installations may still use the original environment variables.
const setting = name => process.env['HYPERCANVAS_' + name] ?? process.env['TACKBOARD_' + name];
const wake = setting('WAKE');
const port = PORT ? Number(PORT) : 4747;

export function start(sessions) {
  return serve({
    sessions,
    data: setting('DATA') ?? process.env.HYPERCANVAS_DEFAULT_DATA ?? 'data',
    port,
    host: HOST || (PORT ? '0.0.0.0' : '127.0.0.1'),
    key: setting('KEY'),
    wake,
    localCodex: !wake && setting('CODEX') !== 'off',
  });
}

if (!new URL(import.meta.url).search) await run();

async function run() {
  const app = await start().catch((err) => {
    console.error(err.code === 'EADDRINUSE' ? `hypercanvas did not start. Port ${port} is already in use. To restart hypercanvas, stop the existing server first, then run npm start again.` : err);
    process.exit(1);
  });

  console.log(`hypercanvas is running at ${app.address} (PID ${process.pid}). Press Ctrl+C here to stop it.`);
  console.log(`Make new boards from this private link: ${app.startLink}`);
  if (process.argv.includes('--open')) {
    const [cmd, args] = process.platform === 'darwin' ? ['open', []] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '']] : ['xdg-open', []];
    spawn(cmd, [...args, app.startLink], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  }

  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    await app.close();
    process.exit(0);
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, stop);
}
