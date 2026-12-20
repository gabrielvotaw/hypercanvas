// The watcher owns shared Desktop connections across HTTP server generations.
export function watchServer(watch, load, delay = 400, logger = console) {
  const sessions = new Map(), watchers = [];
  let app, timer, stopping, version = 0, waiting = false, started = false;
  let running = Promise.resolve();

  function reload() {
    if (stopping) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      running = running.then(update).catch(error => logger.error('Reload failed. Save to retry.', error));
    }, delay);
  }

  async function update() {
    if (stopping) return;
    // Check syntax and load dependencies before interrupting a working server.
    const start = !app?.agentBusy && await load(++version);
    if (stopping) return;
    if (!start || app?.agentBusy) {
      if (!waiting) logger.log('Update pending. Waiting for Codex to finish.');
      waiting = true;
      return reload();
    }
    waiting = false;
    await app?.close({ preserveShared: true });
    app = null;
    if (stopping) return;
    app = await start(sessions);
    logger.log(`hypercanvas is running at ${app.address} (PID ${process.pid}).`);
    if (!started) logger.log(`Make new boards from this private link: ${app.startLink}`);
    started = true;
  }

  function stop() {
    if (stopping) return stopping;
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
    stopping = running.then(async () => {
      await app?.close();
      for (const session of sessions.values()) session.close();
      sessions.clear();
    });
    return stopping;
  }

  for (const [dir, pattern] of [
    ['.', /^server\.js$/],
    ['src', /\.js$/],
    ['public', /^(geometry|layout|sections|search)\.js$/],
  ]) {
    watchers.push(watch(new URL('../' + dir + '/', import.meta.url), (_, file) => {
      if (file && pattern.test(file)) reload();
    }));
  }
  running = running.then(update).catch(error => logger.error('Start failed. Save to retry.', error));
  return { reload, stop };
}
