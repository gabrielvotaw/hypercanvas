import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Boards } from '../src/boards.js';
import { LocalAgent } from '../src/local-agent.js';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { protocol, windowsCli } from '../src/codex.js';
import { serve } from '../src/server.js';
import { agent } from '../src/agent.js';

test('only Desktop answers shared Git command approvals, with outstanding prompts rejected on exit', async () => {
  let exit;
  const replies = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), kill() {},
    async open(thread, ended) { exit = ended; },
  });
  child.stdin.on('data', line => replies.push(JSON.parse(line)));
  const client = protocol(child, () => {});
  const receive = message => child.stdout.write(JSON.stringify(message) + '\n');
  const request = (id, threadId) => receive({ id, method: 'item/commandExecution/requestApproval', params: { threadId } });
  request(1, 'paired');
  await client.open('paired', () => {});
  request(2, 'other');
  request(3, 'paired');
  receive({ method: 'serverRequest/resolved', params: { threadId: 'paired', requestId: 3 } });
  request(4, 'paired');
  assert.deepEqual(replies.map(r => r.id), [1, 2]);
  exit();
  request(5, 'paired');
  assert.deepEqual(replies.map(r => r.id), [1, 2, 4, 5]);
  assert.ok(replies.every(r => r.error && !r.result));
  client.close();
});

test('Windows CLI discovery prefers PATH and falls back to the installed Desktop package', async () => {
  const path = 'C:/tools;"C:/Program Files/Codex"';
  const files = new Set(['C:/Apps/Desktop/app/resources/codex.exe']);
  const exists = async file => files.has(file.replaceAll('\\', '/'));
  let lookups = 0;
  const find = () => windowsCli(path, async () => { lookups++; return 'C:/Apps/Desktop'; }, exists);
  files.add('C:/Program Files/Codex/codex.exe');
  assert.deepEqual(await find(), ['C:\\Program Files\\Codex\\codex.exe']);
  files.delete('C:/Program Files/Codex/codex.exe');
  files.add('C:/tools/codex.cmd');
  files.add('C:/tools/node_modules/@openai/codex/bin/codex.js');
  assert.deepEqual(await find(), [process.execPath, 'C:\\tools\\node_modules\\@openai\\codex\\bin\\codex.js']);
  assert.equal(lookups, 0);
  files.delete('C:/tools/codex.cmd');
  assert.deepEqual(await find(), ['C:\\Apps\\Desktop\\app\\resources\\codex.exe']);
  assert.equal(lookups, 1);
});

test('the project picker distinguishes a missing executable from an expired login', async () => {
  const picker = start => new LocalAgent({ dir: '.' }, '', () => ({ init: start, close() {} })).request({ action: 'projects' });
  await assert.rejects(picker(() => windowsCli('', async () => '')), /could not start Codex/);
  await assert.rejects(picker(() => { throw Error('401 Unauthorized'); }), /Sign in with codex login/);
});

async function setup(t) {
  const data = await mkdtemp(join(tmpdir(), 'tb-connect-'));
  const boards = new Boards(data);
  const board = await boards.create('Sample');
  const url = 'http://localhost/b/' + board.id;
  const calls = [], clients = [];
  let locked = false;
  const start = (link, event, shared) => {
    const client = {
      shared,
      async openDesktop(id, onExit) {
        this.opened = id;
        this.exitDesktop = onExit;
      },
      init: async () => {},
      close() { this.closed = true; },
      event,
      async rpc(method, params) {
        calls.push({ method, params });
        if (method === 'project/list') return { data: [{ name: 'Project', roots: [{ path: data }] }] };
        if (method === 'thread/list') return { data: [
          { name: 'Existing', cwd: data, id: 'old', projectId: null },
          { name: 'Standalone', cwd: join(data, 'scratch'), id: 'solo', projectId: null },
          { name: 'No folder', id: 'empty' },
        ] };
        if (method === 'thread/resume' && locked) throw Error('thread already has an active writer');
        if (method === 'turn/start') return { turn: { id: 'turn' } };
        return { activePermissionProfile: { id: params.permissions }, thread: { id: params.threadId || 'new', status: { type: 'idle' } } };
      },
    };
    clients.push(client);
    return client;
  };
  const connect = () => new LocalAgent(board, url, start, true);
  const local = connect();
  const mark = id => board.apply([{ op: 'put', item: { id, type: 'note', x: 0, y: 0, text: 'Private note', open: true } }], { feedback: true });
  const read = () => agent(board, url, { method: 'GET', parts: ['inbox'], query: new URLSearchParams() });
  const turns = () => calls.filter(call => call.method === 'turn/start').map(call => call.params);
  const complete = () => clients.at(-1).event('turn/completed', { threadId: 'new', turn: { status: 'completed' } });
  t.after(async () => {
    local.close();
    await boards.stopNotifications();
    await boards.flush();
    await rm(data, { recursive: true, force: true });
  });
  return { data, board, local, connect, mark, read, calls, turns, clients, complete, lock: value => { locked = value; } };
}

for (const shared of [false, true]) {
  test(`Git permissions stay scoped to the editable checkout in ${shared ? 'shared' : 'ordinary'} turns`, async t => {
    const { local, data, calls, turns, mark, board } = await setup(t);
    const git = join(data, '.git');
    await mkdir(git);
    await local.request({ action: 'connect', cwd: data, edit: true, thread: shared ? 'old' : undefined });
    if (shared) await local.request({ action: 'share' });
    await mark('commit');
    await board.notifications.deliver();
    const settings = calls.at(-2).params;
    assert.equal(settings.sandbox, undefined);
    assert.equal(settings.permissions, 'hypercanvas-project');
    assert.equal(settings.approvalPolicy, shared ? 'on-request' : 'never');
    assert.equal(turns()[0].approvalPolicy, settings.approvalPolicy);
    if (shared) assert.match(turns()[0].toolOutput.output, /request approval in Codex Desktop/);
    const profile = settings.config.permissions[settings.permissions];
    assert.equal(profile.extends, ':workspace');
    assert.equal(profile.network.enabled, true);
    if (process.platform === 'win32') {
      if (!shared) assert.match(turns()[0].toolOutput.output, /sslBackend=openssl/);
      assert.equal(settings.config.shell_environment_policy.set.GIT_CONFIG_COUNT, undefined);
    }
    assert.deepEqual(profile.filesystem, {
      [git]: 'write', [join(git, 'config')]: 'read', [join(git, 'config.worktree')]: 'read',
      [join(git, 'hooks')]: 'read',
    });
    assert.equal(turns()[0].permissions, settings.permissions);
    assert.equal(turns()[0].sandboxPolicy, undefined);
    assert.equal(turns()[0].cwd, data);
  });
}

test('Git pointer files never grant writes outside the selected folder', async t => {
  const { local, data, calls, mark, board, turns } = await setup(t);
  await writeFile(join(data, '.git'), 'gitdir: ../another-project/.git');
  await local.request({ action: 'connect', cwd: data, edit: true });
  await mark('question');
  await board.notifications.deliver();
  assert.equal(calls[0].params.permissions, undefined);
  assert.deepEqual(turns()[0].sandboxPolicy.writableRoots, [data]);
});

test('restored project pairings use native networking independent of the old localhost setting', async t => {
  const { local, data, mark, board, calls, turns } = await setup(t);
  await mkdir(join(data, '.git'));
  await writeFile(local.file, JSON.stringify({ cwd: data, thread: 'old', edit: false, localhost: false }));
  const { pairing } = await local.request({ action: 'restore' });
  assert.equal('localhost' in pairing, false);
  await mark('question');
  await board.notifications.deliver();
  assert.equal(turns()[0].threadId, 'old');
  assert.deepEqual(turns()[0].sandboxPolicy, { type: 'readOnly', networkAccess: true });
  assert.deepEqual(calls.map(c => c.method), ['thread/resume', 'turn/start']);
});

test('a previously enabled localhost preference cannot enable network access without a project', async t => {
  const { local, mark, board, turns } = await setup(t);
  await writeFile(local.file, JSON.stringify({ cwd: null, thread: 'solo', edit: true, localhost: true }));
  const { pairing } = await local.request({ action: 'restore' });
  assert.equal(pairing.edit, false);
  await mark('question');
  await board.notifications.deliver();
  assert.deepEqual(turns()[0].sandboxPolicy, { type: 'readOnly', networkAccess: false });
});

test('No project comes first and only offers standalone chats', async t => {
  const { local, data, calls, board, mark } = await setup(t);
  const { projects } = await local.request({ action: 'projects' });
  assert.equal(projects[0].cwd, null);
  assert.deepEqual(projects[0].chats.map(c => c.id), ['solo', 'empty']);
  assert.equal(projects[1].cwd, data);
  assert.deepEqual(projects[1].chats.map(c => c.id), ['old']);
  await assert.rejects(local.request({ action: 'connect', cwd: data, thread: 'solo' }), /in this project/);
  await assert.rejects(local.request({ action: 'connect', cwd: null, thread: 'old' }), /without a project/);
  const result = await local.request({ action: 'connect', cwd: null, thread: 'solo', edit: true });
  assert.equal(result.pairing.edit, false);
  assert.equal(result.pairing.cwd, null);
  assert.ok(!calls.some(c => c.method === 'thread/resume'));
  await mark('question');
  await board.notifications.deliver();
  assert.equal(calls.at(-2).params.threadId, 'solo');
  assert.equal(calls.at(-2).params.sandbox, 'read-only');
});

test('new standalone chats use a temporary folder and stay read-only on restore', async t => {
  const { local, connect, mark, calls, board, read, complete } = await setup(t);
  await local.request({ action: 'connect', cwd: null, edit: true });
  assert.equal(calls.length, 0);
  await board.notifications.control('indefinite');
  await mark('question');
  await board.notifications.control('send');
  const start = calls.at(-2);
  assert.equal(start.method, 'thread/start');
  assert.equal(start.params.sandbox, 'read-only');
  assert.notEqual(start.params.cwd, process.cwd());
  await read();
  complete();
  local.close();
  const next = connect();
  const restored = await next.request({ action: 'restore' });
  assert.equal(restored.pairing.cwd, null);
  assert.equal(calls.length, 2);
  await mark('followup');
  await board.notifications.control('send');
  assert.equal(calls.at(-2).params.threadId, 'new');
  assert.notEqual(calls.at(-2).params.cwd, start.params.cwd);
  assert.equal(calls.at(-2).params.sandbox, 'read-only');
  await next.request({ action: 'disconnect' });
});

test('local Codex uses the existing pause queue, coalesces feedback and restores the same thread', async t => {
  const { data, board, local, connect, mark, read, complete, calls, turns } = await setup(t);
  await board.notifications.control('indefinite');
  await local.request({ action: 'connect', cwd: data });
  assert.equal(calls.length, 0);
  await mark('note-one');
  await mark('note-two');
  assert.equal(turns().length, 0);
  await board.notifications.control('send');
  await board.notifications.control('send');
  assert.equal(turns().length, 1);
  assert.equal(calls[0].params.sandbox, 'read-only');
  assert.deepEqual(turns()[0].sandboxPolicy, { type: 'readOnly', networkAccess: true });
  assert.deepEqual(turns()[0].input, []);
  assert.equal(turns()[0].toolOutput.namespace, 'hypercanvas');
  assert.ok(!JSON.stringify(turns()).includes('Private note'));
  assert.equal(board.notifications.pending, true);
  assert.match(await read(), /Private note/);
  assert.equal(board.notifications.pending, false);
  await mark('three');
  await board.notifications.control('send');
  assert.equal(turns().length, 1);
  complete();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(turns().length, 2);
  await read();
  complete();
  assert.equal(local.status().state, 'connected');
  assert.equal(board.notifications.until, -1);
  local.close();
  const next = connect();
  await next.request({ action: 'restore' });
  assert.equal(calls.at(-2).method, 'thread/resume');
  assert.equal(calls.at(-2).params.threadId, 'new');
  assert.equal(turns().length, 2);
  await next.request({ action: 'disconnect' });
  assert.equal(board.wake, undefined);
  assert.equal((await connect().request({ action: 'restore' })).state, 'offline');
});

test('a busy chat stays paired and a paused manual send can retry without branching', async t => {
  const { data, local, calls, lock, turns, clients, board, mark, read } = await setup(t);
  lock(true);
  await board.notifications.control('indefinite');
  await local.request({ action: 'connect', cwd: data, thread: 'old', edit: true });
  await mark('question');
  assert.equal((await board.notifications.control('send')).waiting, true);
  const busy = local.status();
  assert.equal(busy.state, 'waiting');
  assert.equal(board.notifications.pending, true);
  assert.match(busy.message, /open in another app/);
  assert.equal(clients.at(-1).closed, true);
  lock(false);
  assert.equal((await local.request({ action: 'retry' })).state, 'working');
  assert.equal(calls.at(-2).params.sandbox, 'workspace-write');
  assert.equal(calls.at(-2).params.config.sandbox_workspace_write.network_access, true);
  assert.equal(turns()[0].sandboxPolicy.networkAccess, true);
  assert.equal(calls.at(-2).params.threadId, 'old');
  assert.equal(turns().length, 1);
  await read();
  clients.at(-1).event('turn/completed', { threadId: 'old', turn: { status: 'completed' } });
  assert.equal(clients.at(-1).closed, true);
  assert.equal(local.state, 'connected');
  assert.equal(board.notifications.until, -1);
  assert.ok(!calls.some(c => c.method === 'thread/start'));
});

test('a waiting chat resumes automatically once and releases the writer after the turn', async t => {
  const { board, local, data, mark, lock, turns, clients, read } = await setup(t);
  await local.request({ action: 'connect', cwd: data, thread: 'old' });
  lock(true);
  local.delay = 10; // Shorten just the first backoff for this test.
  await mark('waiting');
  await board.notifications.deliver();
  assert.equal(local.state, 'waiting');
  assert.equal(turns().length, 0);
  lock(false);
  for (let i = 0; !turns().length && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(turns().map(turn => turn.threadId), ['old']);
  await read();
  clients.at(-1).event('turn/completed', { threadId: 'old', turn: { status: 'completed' } });
  assert.equal(local.state, 'connected');
  assert.ok(clients.every(c => c.closed));
  assert.equal(board.notifications.pending, false);
});

test('pausing, reading, withdrawing and disconnecting cancel pending handoffs', async t => {
  const { board, local, data, mark, lock, turns, read } = await setup(t);
  await local.request({ action: 'connect', cwd: data, thread: 'old' });
  lock(true);
  await mark('first');
  await board.notifications.deliver();
  assert.equal(local.state, 'waiting');
  await board.notifications.control('indefinite');
  assert.equal(local.state, 'connected');
  assert.equal(board.notifications.pending, true);
  await board.notifications.control('resume');
  assert.equal(local.state, 'waiting');
  await read();
  assert.equal(local.state, 'connected');
  await mark('second');
  await board.notifications.deliver();
  assert.equal(local.state, 'waiting');
  await board.apply([{ op: 'del', id: 'second' }]);
  assert.equal(local.state, 'connected');
  await mark('third');
  await board.notifications.deliver();
  await local.request({ action: 'disconnect' });
  assert.equal(local.state, 'offline');
  assert.equal(board.notifications.pending, true);
  assert.equal(turns().length, 0);
});

test('shared Desktop uses the paired thread and waits for a typed turn, then returns to idle handoff', async t => {
  const { board, local, data, mark, clients, turns, read } = await setup(t);
  await local.request({ action: 'connect', cwd: data, thread: 'old', edit: true });
  const result = await local.request({ action: 'share' });
  assert.equal(result.shared, true);
  const client = clients.at(-1);
  assert.equal(client.shared, true);
  assert.equal(client.opened, 'old');
  const finish = () => client.event('turn/completed', { threadId: 'old', turn: { status: 'completed' } });
  client.event('turn/started', { threadId: 'old' });
  await mark('question');
  await board.notifications.deliver();
  assert.equal(turns().length, 0);
  finish();
  assert.equal(turns().length, 1);
  assert.equal(turns()[0].threadId, 'old');
  assert.deepEqual(turns()[0].input, []);
  assert.deepEqual(turns()[0].sandboxPolicy, {
    type: 'workspaceWrite', writableRoots: [data], networkAccess: true,
    excludeTmpdirEnvVar: true, excludeSlashTmp: true,
  });
  await read();
  finish();
  assert.equal(local.status().shared, true);
  assert.equal(local.state, 'connected');
  assert.equal(clients.at(-1), client);
  client.exitDesktop();
  assert.equal(client.closed, true);
  assert.equal(local.status().shared, false);
  await mark('followup');
  await board.notifications.deliver();
  assert.equal(clients.at(-1).shared, false);
  assert.equal(turns()[1].threadId, 'old');
});

test('opening a shared chat drains a pending handoff without enabling project writes', async t => {
  const { board, local, mark, clients, lock, turns } = await setup(t);
  await local.request({ action: 'connect', cwd: null, thread: 'solo' });
  await mark('question');
  lock(true);
  await board.notifications.deliver();
  assert.equal(local.state, 'waiting');
  lock(false);
  await local.request({ action: 'share' });
  assert.equal(turns().length, 1);
  assert.deepEqual(turns()[0].sandboxPolicy, { type: 'readOnly', networkAccess: false });
  assert.equal(turns()[0].approvalPolicy, 'never');
  assert.equal(clients.at(-1).opened, 'solo');
});

test('shared startup cannot take an occupied chat and preserves the original pairing', async t => {
  const { local, data, clients, lock, turns } = await setup(t);
  await local.request({ action: 'connect', cwd: data, thread: 'old' });
  lock(true);
  const status = await local.request({ action: 'share' });
  assert.match(status.message, /original Codex app/);
  assert.equal(status.shared, false);
  assert.equal(clients.at(-1).closed, true);
  assert.equal(status.pairing.thread, 'old');
  assert.equal(turns().length, 0);
});

test('a failed inbox read leaves pending feedback available without a retry loop', async t => {
  const { data, local, board, mark, complete, turns } = await setup(t);
  await local.request({ action: 'connect', cwd: data });
  await board.notifications.control('indefinite');
  await mark('question');
  await board.notifications.control('send');
  complete();
  assert.equal(local.status().state, 'error');
  assert.equal(board.notifications.pending, true);
  assert.equal(turns().length, 1);
});

test('only a local owner can access Codex settings and the board payload excludes private paths', async t => {
  const { data, board } = await setup(t);
  for (const localCodex of [true, false]) {
    const app = await serve({ data, localCodex, port: 0, key: 'owner' });
    try {
      const url = app.address + '/b/' + board.id;
      const request = (key, headers = {}) => fetch(url + '/codex', {
        method: 'POST', headers: { origin: app.address, ...headers }, body: JSON.stringify({ action: 'status', key }),
      });
      assert.equal((await request('owner')).status, localCodex ? 200 : 403);
      assert.equal((await request('guest')).status, 403);
      assert.equal((await request('owner', { origin: 'https://example.org' })).status, 403);
      assert.equal((await request('owner', { 'x-forwarded-host': 'example.org' })).status, 403);
      assert.deepEqual(await (await fetch(url + '/board')).json(), { name: 'Sample', items: [] });
    } finally { await app.close(); }
  }
});
