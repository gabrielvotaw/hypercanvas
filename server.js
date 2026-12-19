import { spawn } from 'node:child_process';
import { serve } from './src/server.js';

// Hosts set PORT. Without it this is someone's own computer, so stay private to it.
const { PORT, HOST, TACKBOARD_DATA = 'data', TACKBOARD_KEY } = process.env;
const port = PORT ? Number(PORT) : 4747;
const app = await serve({
  data: TACKBOARD_DATA,
  port,
  host: HOST || (PORT ? '0.0.0.0' : '127.0.0.1'),
  key: TACKBOARD_KEY,
  wake: process.env.TACKBOARD_WAKE,
}).catch((err) => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${port} is in use. If Tackboard is already running, open http://localhost:${port}` : err);
  process.exit(1);
});

console.log(`Tackboard is running at ${app.address}`);
console.log(`Make new boards from this private link: ${app.startLink}`);
if (process.argv.includes('--open')) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', []] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '']] : ['xdg-open', []];
  spawn(cmd, [...args, app.startLink], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, async () => {
  if (stopping) process.exit(1);
  stopping = true;
  await app.close();
  process.exit(0);
});
