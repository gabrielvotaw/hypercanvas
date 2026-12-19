import http from 'node:http';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ASSET_NAME, MAX_ASSET_BYTES, MIME } from './images.js';
import { Boards } from './boards.js';
import { agent } from './agent.js';
import { configureWake } from './wake.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const FILES = {
  '/app.js': 'text/javascript; charset=utf-8',
  '/geometry.js': 'text/javascript; charset=utf-8',
  '/sections.js': 'text/javascript; charset=utf-8',
  '/search.js': 'text/javascript; charset=utf-8',
  '/layout.js': 'text/javascript; charset=utf-8',
  '/home.js': 'text/javascript; charset=utf-8',
  '/style.css': 'text/css; charset=utf-8',
  '/fonts/shantell-sans.woff2': 'font/woff2',
  '/fonts/shantell-sans-ext.woff2': 'font/woff2',
};
// The links are private, so keep them out of search engines and other sites' logs.
const PRIVATE = { 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff' };

/**
 * Start the site. Boards are kept in `data`. New boards can only be made by someone
 * with the start key, so strangers who find the site can't fill the disk.
 */
export async function serve({ data, port = 4747, host = '127.0.0.1', key, wake } = {}) {
  await fs.mkdir(data, { recursive: true });
  const startKey = key || await savedKey(path.join(data, 'start-key'));
  const boards = new Boards(data);
  const stopWake = await configureWake(boards, wake);
  const streams = new Set();

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (res.headersSent) return res.destroy();
      const status = err.status ?? (err instanceof SyntaxError || !err.code ? 400 : 500);
      if (status === 500) console.error(err);
      const message = status === 500 ? 'something went wrong on the server' : err.message;
      if (/\/agent(\/|$|\?)/.test(req.url)) send(res, status, `Error: ${message}\n`);
      else json(res, { error: message }, status);
    });
  });

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const [, top, id, action, ...rest] = url.pathname.split('/').map(decodeURIComponent);
    const get = req.method === 'GET' || req.method === 'HEAD', post = req.method === 'POST';
    if (!get && !post) return send(res, 405, 'Not supported\n');

    if (get && FILES[url.pathname]) return page(res, url.pathname.slice(1), FILES[url.pathname]);
    if (get && (url.pathname === '/' || (top === 'start' && id && !action))) return page(res, 'home.html');
    if (get && url.pathname === '/health') return send(res, 200, 'ok\n');
    if (get && url.pathname === '/robots.txt') return send(res, 200, 'User-agent: *\nDisallow: /\n');
    if (post && url.pathname === '/boards') {
      const { name, key: given } = JSON.parse(await body(req, 10_000));
      if (!same(given, startKey)) return json(res, { error: 'this start link is not valid' }, 403);
      return json(res, { id: (await boards.create(name)).id });
    }
    if (top !== 'b') return send(res, 404, 'Not found\n');

    const board = await boards.open(id ?? '');
    if (!board) return get && !action ? page(res, 'home.html', undefined, 404) : json(res, { error: 'there is no board at this link' }, 404);

    if (action === undefined && get) return page(res, 'index.html');
    if (action === 'assets' && get && rest.length === 1) return asset(req, res, board, rest[0]);
    if (action === 'agent') return forAgent(req, res, board, url, rest.filter(Boolean));
    if (rest.length) return json(res, { error: 'not found' }, 404);
    switch (`${req.method} ${action}`) {
      case 'GET board': return json(res, { name: board.name, items: board.all() });
      case 'GET events': return events(res, board, url.searchParams.get('page'));
      case 'GET notifications': return json(res, board.notifications.status());
      case 'POST notifications': {
        const { action } = JSON.parse(await body(req, 1000));
        return json(res, await board.notifications.control(action));
      }
      case 'POST busy': {
        const { page, ...busy } = JSON.parse(await body(req, 100_000));
        board.busy(page, busy);
        return json(res, { ok: true });
      }
      case 'POST ops': {
        const { ops } = JSON.parse(await body(req, 20 * 1024 * 1024));
        if (!Array.isArray(ops)) throw new Error('ops must be a list');
        return json(res, { saved: await board.apply(ops, { feedback: true }) });
      }
      case 'GET history': return json(res, board.history());
      case 'POST undo': case 'POST redo': {
        const { id: change } = JSON.parse(await body(req, 10_000));
        return json(res, await board.revert(change, action === 'undo'));
      }
      case 'POST settle': {
        const { ids, by } = JSON.parse(await body(req, 200_000));
        return json(res, { settled: (await board.settle(ids, by)).id });
      }
      case 'POST restore': return json(res, { back: await board.restore(JSON.parse(await body(req, 10_000)).id) });
      case 'POST assets': return json(res, await board.addAsset(await body(req, MAX_ASSET_BYTES)));
      case 'POST name': return json(res, { name: await board.rename(JSON.parse(await body(req, 10_000)).name) });
      default: return json(res, { error: 'not found' }, 404);
    }
  }

  function stream(res, type) {
    res.writeHead(200, { ...PRIVATE, 'content-type': type, 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    const gone = new AbortController();
    const beat = setInterval(() => res.write(type.startsWith('text/event') ? ': \n\n' : '\n'), 20_000); // or proxies hang up
    streams.add(res);
    res.on('close', () => { clearInterval(beat); streams.delete(res); gone.abort(); });
    return gone.signal;
  }
  function events(res, board, page) {
    const gone = stream(res, 'text/event-stream');
    res.write('retry: 1000\n\n');
    const tell = (event, detail) => res.write(`event: ${event}\ndata: ${JSON.stringify(detail)}\n\n`);
    board.watchers.add(tell);
    tell('busy', board.whoIsBusy());
    tell('agents', board.agentsNow());
    tell('notifications', board.notifications.status());
    gone.addEventListener('abort', () => {
      board.watchers.delete(tell);
      // A page that is gone is not busy any more.
      if (page && board.present.has(page)) board.busy(page, {});
    });
  }

  async function forAgent(req, res, board, url, parts) {
    const proto = req.headers['x-forwarded-proto']?.split(',')[0] === 'https' ? 'https' : 'http';
    const reply = await agent(board, `${proto}://${req.headers.host}/b/${board.id}`, {
      method: req.method, parts, query: url.searchParams, body: req.method === 'POST' ? await body(req, MAX_ASSET_BYTES) : null,
    });
    if (typeof reply === 'string') return send(res, 200, reply);
    const gone = stream(res, 'text/plain; charset=utf-8');
    const text = await reply.wait(gone);
    if (!gone.aborted) res.end(text);
  }

  await new Promise((ok, fail) => { server.once('error', fail); server.listen(port, host, ok); });
  const address = `http://localhost:${server.address().port}`;
  return {
    boards, address, startLink: `${address}/start/${startKey}`,
    async close() {
      await boards.stopNotifications();
      stopWake();
      for (const res of streams) res.end();
      server.close();
      server.closeIdleConnections();
      await boards.flush();
      server.closeAllConnections();
    },
  };
}

async function savedKey(file) {
  const saved = await fs.readFile(file, 'utf8').catch(() => '');
  if (saved.trim()) return saved.trim();
  const key = randomBytes(12).toString('hex');
  await fs.writeFile(file, `${key}\n`, { mode: 0o600 });
  return key;
}
const same = (a, b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function page(res, file, type = 'text/html; charset=utf-8', status = 200) {
  const content = await fs.readFile(path.join(PUBLIC, file));
  res.writeHead(status, {
    ...PRIVATE, 'content-type': type, 'cache-control': type.startsWith('font') ? 'public, max-age=31536000' : 'no-cache',
    'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  });
  res.end(content);
}

async function asset(req, res, board, name) {
  const file = ASSET_NAME.test(name) && board.assetPath(name);
  const stat = file && await fs.stat(file).catch(() => null);
  if (!stat) return send(res, 404, 'Not found\n');
  const headers = {
    ...PRIVATE, 'content-type': MIME[name.split('.')[1]], 'cache-control': 'private, max-age=31536000, immutable', 'accept-ranges': 'bytes',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", // scripts inside SVGs never run
  };
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? ''); // Safari needs this for video
  const start = range ? +range[1] : 0, end = range?.[2] ? Math.min(+range[2], stat.size - 1) : stat.size - 1;
  if (range && start <= end) res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${stat.size}`, 'content-length': end - start + 1 });
  else res.writeHead(200, { ...headers, 'content-length': stat.size });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file, range && start <= end ? { start, end } : {}).on('error', () => res.destroy()).pipe(res);
}

function send(res, status, text) {
  res.writeHead(status, { ...PRIVATE, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}
function json(res, data, status = 200) {
  res.writeHead(status, { ...PRIVATE, 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}
async function body(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error(limit === MAX_ASSET_BYTES ? 'that file is over the 25 MB limit' : 'that is too much at once'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
