import { watch } from 'node:fs';
import { register } from 'node:module';
import { createInterface } from 'node:readline';
import { watchServer } from './dev/watch.js';

register('./dev/loader.js', import.meta.url);
const dev = watchServer(watch, async version => (await import(`./server.js?hypercanvasDev=${version}`)).start);
const input = createInterface({ input: process.stdin });
input.on('line', line => {
  if (line.trim() === 'rs') dev.reload();
});
async function stop() {
  await dev.stop();
  process.exit(0);
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, stop);
console.log('Watching hypercanvas server files. Type rs and press Enter to reload. Ctrl+C stops hypercanvas.');
