import { lstat, mkdtemp, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { platform, tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { codex, feedback, projects } from './codex.js';

const occupied = /active writer|already open in another app|thread .*in use/i;
const gitProfile = 'hypercanvas-project';
// Only a shared Desktop window can show a person the command and ask for consent.
function approvalPolicy(shared, permissions) {
  return shared && permissions === gitProfile ? 'on-request' : 'never';
}
const profileError = 'Codex did not apply the project permission profile. Update Codex and retry.';

// Scope Git writes to this thread's checkout. Never follow a .git pointer
// into a parent repository, linked worktree or another project.
async function projectSettings(cwd) {
  const git = join(cwd, '.git');
  const directory = await lstat(git).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!directory?.isDirectory()) {
    return { sandbox: 'workspace-write', config: { sandbox_workspace_write: { network_access: true } } };
  }
  return {
    permissions: gitProfile,
    config: {
      default_permissions: ':read-only',
      permissions: {
        [gitProfile]: {
          extends: ':workspace',
          network: { enabled: true },
          filesystem: {
            [git]: 'write',
            [join(git, 'hooks')]: 'read',
            [join(git, 'config')]: 'read',
            [join(git, 'config.worktree')]: 'read',
          },
        },
      },
    },
  };
}

function explain(error) {
  const message = error.message || '';
  if (/^(hypercanvas could not start Codex|Codex stopped|Codex timed out)/.test(message)) return message;
  if (/not logged in|login required|authentication required|unauthorized|\b401\b/i.test(message)) return 'Sign in with codex login, then retry.';
  return 'Codex could not open this conversation. Check your CLI version and sign-in, or choose another chat.';
}

// Ordinary pairings acquire the writer for one batch. A shared window keeps
// one writer for both clients until the Desktop session ends.
export class LocalAgent {
  constructor(board, url, start = codex, desktop = platform() === 'win32') {
    this.board = board;
    this.url = url;
    this.start = start;
    this.desktop = desktop;
    this.desktopPool = {};
    this.file = join(board.dir, 'local-codex.json');
    this.state = 'offline';
    this.writes = Promise.resolve();
  }

  status() {
    return { state: this.state, pairing: this.pairing, message: this.message,
      desktop: this.desktop, shared: !!this.shared };
  }
  set(state, message) {
    this.state = state;
    this.message = message;
    // Only send a refresh signal. Project and chat names stay off the shared event stream.
    this.board.tell('connection', null);
  }

  async request({ action, cwd, thread, edit = false }) {
    if (action === 'status') return this.status();
    if (action === 'projects') return { projects: await projects(this.start).catch(e => { throw Error(explain(e)); }) };
    if (this.locked) throw Error('Connection change in progress.');
    this.locked = true;
    try {
      if (action === 'restore') {
        if (this.state === 'offline') {
          const file = await readFile(this.file, 'utf8').catch(e => { if (e.code !== 'ENOENT') throw e; });
          if (file) {
            const { cwd, thread, title, edit } = JSON.parse(file);
            this.pairing = { cwd, thread, title: title === 'Tackboard conversation' ? 'hypercanvas conversation' : title,
              edit: !!cwd && edit === true };
            this.listen();
          }
        }
      } else if (action === 'share' && this.pairing?.thread && ['connected', 'waiting'].includes(this.state) && !this.client) {
        if (!this.desktop) throw Error('Shared Desktop requires Windows.');
        await this.openShared();
      } else if (action === 'disconnect') {
        this.close();
        await this.writes;
        await rm(this.file, { force: true });
        this.pairing = null;
        this.set('offline');
      } else if (action === 'retry' && this.pairing && ['error', 'waiting'].includes(this.state)) {
        if (this.state === 'error') this.listen();
        if (this.board.notifications.pending && (!this.board.notifications.until || this.state === 'waiting'))
          await this.board.notifications.deliver();
      } else if (action === 'connect' && this.state === 'offline') {
        const standalone = cwd === null;
        if (!standalone && (typeof cwd !== 'string' || !isAbsolute(cwd) || /^(\\\\|\/\/)/.test(cwd) || !(await stat(cwd).catch(() => null))?.isDirectory()))
          throw Error('Choose an existing local project folder.');
        let chat;
        if (thread) {
          const folders = await projects(this.start).catch(e => { throw Error(explain(e)); });
          chat = folders.find(f => f.cwd === cwd)?.chats.find(c => c.id === thread);
          if (!chat) throw Error(standalone ? 'Choose a conversation without a project.' : 'Choose a chat in this project.');
        }
        this.pairing = { cwd: standalone ? null : resolve(cwd), thread: chat?.id, title: chat?.name || 'New conversation',
          edit: !standalone && edit === true };
        await this.save();
        if (this.state !== 'error') this.listen();
      } else throw Error('Refresh the board to see the current connection.');
      return this.status();
    } finally { this.locked = false; }
  }

  save() {
    const text = JSON.stringify(this.pairing);
    this.writes = this.writes.then(async () => {
      await writeFile(this.file + '.tmp', text, { mode: 0o600 });
      await rename(this.file + '.tmp', this.file);
    }).catch(() => this.fail('Could not save this connection. Check the hypercanvas data folder.'));
    return this.writes;
  }

  listen(state = 'connected') {
    this.board.wake = {
      local: true, notify: () => this.wake(),
      waiting: () => this.state === 'waiting',
      pause: () => this.cancelPending(),
      acknowledge: () => { this.awaitingInbox = false; this.cancelPending(); },
    };
    this.set(state);
    this.board.notifications.publish();
    this.board.notifications.schedule();
  }

  cancelPending() {
    this.queued = false;
    if (this.state === 'waiting' || this.state === 'connecting') {
      this.release();
      this.set('connected');
    }
  }

  waitForWriter() {
    this.release();
    const paused = this.board.notifications.until;
    this.set('waiting', 'This chat is open in another app. Feedback is still in the inbox. ' +
      (paused ? 'Close the chat there and choose Retry to send while paused.' : 'hypercanvas will retry automatically when the chat is free.'));
    if (!paused) {
      this.delay = Math.min((this.delay || 5000) * 2, 60000);
      this.retryTimer = setTimeout(() => {
        const queue = this.board.notifications;
        if (this.state !== 'waiting' || !queue.pending || queue.until || queue.timer) return;
        queue.deliver();
      }, this.delay).unref();
    }
  }

  async wake() {
    if (!this.board.wake?.local || !this.board.notifications.pending) return false;
    if (this.state === 'opening' || this.state === 'working' || this.state === 'connecting') {
      if (!this.awaitingInbox) this.queued = true;
      return true;
    }
    if (!this.shared && !await this.acquire(false)) return false;
    return this.submit();
  }

  async openShared() {
    const waiting = this.state === 'waiting' && !this.board.notifications.until;
    if (!await this.acquire(true)) return;
    const client = this.client;
    try {
      await client.openDesktop(this.id, () => {
        if (this.client !== client || !this.shared) return;
        this.shared = false;
        if (this.state !== 'working') {
          this.release();
          this.set('connected');
        }
      });
      if (this.client !== client) return;
      this.shared = true;
      if (this.state !== 'working') this.set('connected');
      if (this.queued || (waiting && !this.board.notifications.until)) {
        this.queued = false;
        await this.wake();
      }
    } catch {
      if (this.client !== client) return;
      this.release();
      this.set('connected', 'Desktop could not open the shared chat. The regular board connection is still available.');
      this.board.notifications.schedule();
    }
  }

  async acquire(shared) {
    clearTimeout(this.retryTimer);
    const { cwd, thread, edit } = this.pairing;
    this.set(shared ? 'opening' : 'connecting');
    const client = this.start(this.url, (method, params) => {
      if (this.client === client) this.event(method, params);
    }, shared, this.desktopPool, thread);
    this.client = client;
    try {
      await client.init();
      if (this.client !== client) return false;
      // Codex still needs a working directory. Keep standalone chats out of
      // hypercanvas's source tree and never persist a temporary path as a project.
      if (cwd === null) {
        const scratch = await mkdtemp(join(tmpdir(), 'hypercanvas-chat-'));
        if (this.client !== client) { await rmdir(scratch); return false; }
        this.scratch = scratch;
      }
      const access = cwd && edit ? await projectSettings(cwd) : { sandbox: 'read-only' };
      if (this.client !== client) return false;
      const settings = { cwd: cwd ?? this.scratch, approvalPolicy: approvalPolicy(shared, access.permissions), ...access };
      if (cwd && edit) {
        // Some Windows installations restrict the system temp directory.
        if (platform() === 'win32') {
          const temp = await mkdtemp(join(cwd, '.hypercanvas-tmp-'));
          if (this.client !== client) { await rmdir(temp); return false; }
          this.scratch = temp;
          settings.config.shell_environment_policy = { set: { TEMP: temp, TMP: temp } };
        }
      }
      const result = thread ? await client.rpc('thread/resume', { ...settings, threadId: thread, excludeTurns: true })
        : await client.rpc('thread/start', { ...settings, ephemeral: false });
      if (this.client !== client) return false;
      if (result.thread.status.type === 'active') throw Error('active writer');
      if (settings.permissions && result.activePermissionProfile?.id !== settings.permissions)
        throw Error(profileError);
      this.permissions = settings.permissions;
      this.id = result.thread.id;
      this.delay = 0;
      return true;
    } catch (e) {
      if (this.client === client) {
        if (e.message === profileError) this.fail(profileError);
        else if (shared) {
          this.release();
          const message = e.code === 'PAIRED' ? 'Another board already uses this conversation. Choose a different chat.'
            : e.code === 'LOADED' ? 'This chat is already loaded in the shared window. Close that chat there, then retry from this board.'
            : occupied.test(e.message) ? 'Close this conversation in the original Codex app, then open the shared window again.'
            : e.code === 'ERR_MODULE_NOT_FOUND' ? 'Run npm install in the hypercanvas folder to enable shared windows.'
            : 'Could not start shared mode. Check your Windows Codex Desktop installation.';
          this.set('connected', message);
          this.board.notifications.schedule();
        } else if (thread && occupied.test(e.message)) this.waitForWriter();
        else this.fail(explain(e));
      }
      return false;
    }
  }

  async submit() {
    const client = this.client;
    if (!client || !this.board.notifications.pending) return false;
    this.boardTurn = true;
    this.awaitingInbox = true;
    this.set('working');
    try {
      const params = { threadId: this.id, input: [], toolOutput: feedback };
      if (this.permissions === gitProfile && this.shared) {
        params.toolOutput = { ...feedback, output: feedback.output +
          ' Only commit or push when explicitly requested. If Git cannot write the index or access credentials, request approval in Codex Desktop for the specific Git command. Never change permissions or expose credentials.' };
      } else if (this.permissions === gitProfile && platform() === 'win32') {
        params.toolOutput = { ...feedback, output: feedback.output +
          ' For explicitly requested GitHub HTTPS pushes on Windows, use git -c http.https://github.com/.sslBackend=openssl push if Schannel fails. Keep TLS verification enabled.' };
      }
      // Desktop can change turn settings. Apply the board's permissions to
      // every feedback turn, including the first turn after a reconnect.
      const { cwd, edit } = this.pairing;
      params.cwd = cwd ?? this.scratch;
      params.approvalPolicy = approvalPolicy(this.shared, this.permissions);
      if (this.permissions) params.permissions = this.permissions;
      else params.sandboxPolicy = cwd && edit
        ? { type: 'workspaceWrite', writableRoots: [cwd], networkAccess: true, excludeTmpdirEnvVar: true, excludeSlashTmp: true }
        : { type: 'readOnly', networkAccess: !!cwd };
      const { turn } = await client.rpc('turn/start', params);
      if (this.client !== client) return false;
      if (!turn?.id || turn.status === 'failed') throw Error('Failed turn');
      if (!this.pairing.thread) {
        this.pairing.thread = this.id;
        this.pairing.title = 'hypercanvas conversation';
        await this.save();
      }
      return true;
    } catch {
      if (client === this.client) this.fail('Could not confirm delivery. Check the conversation before retrying.');
      return false;
    }
  }

  event(method, params) {
    if (method === 'closed') return this.fail(params);
    if (method === 'mcpServer/startupStatus/updated' && params.name === 'hypercanvas' && params.status === 'failed'
        && (!params.threadId || params.threadId === (this.id ?? this.pairing?.thread)))
      return this.fail('The hypercanvas tool did not start. Check your Codex CLI installation.');
    if (!this.id || params?.threadId !== this.id) return;
    if (method === 'turn/started' && (this.shared || this.state === 'opening') && !this.boardTurn) this.set('working');
    if (method !== 'turn/completed' || this.state !== 'working') return;
    if (this.boardTurn && params.turn.status !== 'completed') return this.fail('Codex could not finish. Check the chat and sign-in before retrying.');
    if (this.awaitingInbox && this.board.notifications.pending)
      return this.fail('Codex finished without reading the inbox. Your feedback is still waiting.');
    const again = this.queued && this.board.notifications.pending;
    this.boardTurn = this.queued = false;
    if (!this.shared) this.release();
    this.set('connected');
    if (again) this.wake();
  }

  fail(message) {
    this.close();
    this.set('error', message);
  }

  release() {
    clearTimeout(this.retryTimer);
    const client = this.client;
    this.client = null;
    this.permissions = null;
    this.shared = this.boardTurn = false;
    this.id = null;
    this.awaitingInbox = false;
    this.queued = false;
    client?.close();
    if (this.scratch) {
      rmdir(this.scratch).catch(() => {}); // Remove only if still empty.
      this.scratch = null;
    }
  }

  close() {
    this.release();
    if (this.board.wake?.local) {
      delete this.board.wake;
      this.board.notifications.publish();
    }
  }
}
