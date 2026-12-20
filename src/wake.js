import http from 'node:http';
import { randomUUID } from 'node:crypto';

// Only the server operator can pair a board with a listener. Never log the private mapping.
export async function configureWake(boards, setting) {
  if (!setting) return () => {};
  let routes;
  try { routes = JSON.parse(setting); } catch { /* report without echoing the input */ }
  if (!routes || typeof routes !== 'object' || Array.isArray(routes)) {
    throw new Error('HYPERCANVAS_WAKE must be a JSON object mapping board IDs to local listener URLs');
  }
  const active = [];
  for (const [id, address] of Object.entries(routes)) {
    let url;
    try { url = new URL(address); } catch { /* invalid address */ }
    if (url?.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.search || url.hash) {
      throw new Error('HYPERCANVAS_WAKE requires http://127.0.0.1:PORT/path without credentials, query or fragment');
    }
    const board = await boards.open(id);
    if (!board) throw new Error('HYPERCANVAS_WAKE refers to an unknown board');
    // Keep the connector's wake.update/clear interface on the same queue as the toolbar.
    const queue = board.notifications ?? new Notifications(board, {});
    if (!queue.until) queue.clear(); // only a paused batch awaits release after startup
    board.wake = { update: queue.update.bind(queue), clear: queue.clear.bind(queue), notify: () => notify(url) };
    active.push({ board, queue });
  }
  return () => {
    for (const { board, queue } of active) {
      queue.stop();
      delete board.wake;
    }
  };
}

// One batch per board, shared by inbox watches and the optional local listener.
// Store only IDs and the deadline. The inbox itself always comes from the current items.
export class Notifications {
  constructor(board, saved) {
    this.board = board;
    this.until = saved?.until ?? 0; // 0 = on, -1 = paused indefinitely, otherwise epoch ms
    this.questions = new Set(saved?.questions);
    this.marks = new Set(saved?.marks);
    this.waiters = new Set();
    // Existing boards predate the queue. Let their first watch see outstanding feedback.
    if (!saved) for (const i of board.items.values()) {
      if (i.open) this.questions.add(i.id);
      if (i.fresh && i.mark) this.marks.add(i.id);
    }
  }

  toJSON() {
    return { until: this.until, questions: [...this.questions], marks: [...this.marks] };
  }

  get pending() { return !!(this.questions.size || this.marks.size); }
  get ready() { return !!(this.waiters.size || this.board.wake); }
  status() { return { until: this.until, pending: this.pending, ready: this.ready }; }
  publish() { this.board.tell?.('notifications', this.status()); }

  stop() {
    clearTimeout(this.resumeTimer);
    clearTimeout(this.timer);
    this.timer = null;
  }

  scheduleResume() {
    clearTimeout(this.resumeTimer);
    if (this.until > 0) {
      this.resumeTimer = setTimeout(() => {
        this.control('resume').catch(console.error);
      }, Math.max(0, this.until - Date.now())).unref();
    }
  }

  async control(action) {
    if (!['15m', '1h', 'indefinite', 'resume', 'send'].includes(action)) throw new Error('unknown notification action');
    const release = action === 'resume' || action === 'send';
    if (release && !this.until) return { ...this.status(), sent: false };
    if (action !== 'send') {
      this.stop();
      if (!release) this.board.wake?.pause?.();
      const minutes = action === '15m' ? 15 : 60;
      this.until = action === 'resume' ? 0 : action === 'indefinite' ? -1 : Date.now() + minutes * 60_000;
      this.scheduleResume();
    }
    const delivery = release && this.deliver();
    this.publish();
    await this.board.save();
    const sent = await delivery;
    return { ...this.status(), sent, ...(delivery && !sent && (this.board.wake?.waiting?.() ? { waiting: true } : { failed: true })) };
  }

  update(changed, feedback) {
    const pending = this.pending;
    let added = false;
    // An item can be both open and marked. Withdrawing one leaves the other alone.
    for (const [id, [before, after]] of Object.entries(changed)) {
      if (!after?.open) this.questions.delete(id);
      else if (feedback && (!before?.open || before.text !== after.text)) {
        this.questions.add(id);
        added = true;
      }
      if (!after?.fresh || !after.mark) this.marks.delete(id);
      else if (feedback && (!before?.fresh || before.mark !== after.mark)) {
        this.marks.add(id);
        added = true;
      }
    }
    if (pending && !this.pending) this.board.wake?.pause?.();
    if (pending !== this.pending) this.publish();
    if (added || !this.pending) this.schedule();
  }

  schedule() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.until || !this.pending || !this.ready) return;
    const current = setTimeout(async () => {
      try {
        await this.board.saving;
        if (this.timer !== current || this.until) return;
        if (this.deliver()) {
          this.publish();
          await this.board.save?.();
        }
      } catch (err) { console.error(err); }
    }, this.board.quietFor ?? 4000);
    this.timer = current;
  }

  clear() {
    this.board.wake?.acknowledge?.();
    clearTimeout(this.timer);
    this.timer = null;
    this.questions.clear();
    this.marks.clear();
  }

  // Claim this batch synchronously, before another send, resume or timer can see it.
  deliver() {
    this.timer = null;
    if (!this.pending || !this.ready) return false;
    // The local Codex tool acknowledges the batch by actually reading the inbox.
    if (!this.waiters.size && this.board.wake?.local) return this.board.wake.notify();
    this.clear();
    if (!this.waiters.size) return this.board.wake.notify();
    for (const finish of this.waiters) finish();
    return true;
  }

  wait(stop) {
    return new Promise((resolve) => {
      const finish = () => {
        stop.removeEventListener('abort', finish);
        this.waiters.delete(finish);
        if (!this.ready) this.publish();
        resolve();
      };
      if (stop.aborted) return resolve();
      this.waiters.add(finish);
      stop.addEventListener('abort', finish, { once: true });
      this.publish();
      if (!this.timer) this.schedule();
    });
  }
}

// One bounded attempt. No redirects, retries, board identifiers or user-supplied content.
async function notify(url) {
  const ok = await new Promise((resolve) => {
    const request = http.request(url, {
      method: 'POST', agent: false, headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(3000),
    }, (response) => {
      response.resume();
      resolve(response.statusCode >= 200 && response.statusCode < 300);
    });
    request.on('error', () => resolve(false));
    request.end(JSON.stringify({ id: randomUUID() }));
  });
  if (!ok) console.warn('hypercanvas could not deliver a local wake event. Check the listener and read the inbox.');
  return ok;
}
