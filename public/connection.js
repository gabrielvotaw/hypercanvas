export function connection(button, base, recall, showAgents, copy) {
  const dialog = document.querySelector('#connection');
  const $ = selector => dialog.querySelector(selector);
  const form = $('form'), project = $('#codex-project'), folder = $('#codex-folder'), chat = $('#codex-chat');
  const edit = $('#codex-edit');
  const access = (cwd, write) => !cwd ? 'Codex can read and edit this board. No project folder is selected.'
    : (write ? 'Codex can edit this board and project files, commit changes and push to configured Git remotes.' : 'Codex can read project files and edit this board.') +
      ' Project commands can access local services and the internet.';
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const titles = { working: 'Codex is working', connecting: 'Connecting to Codex…', opening: 'Opening Codex…', connected: 'Codex ready', waiting: 'Waiting for Codex chat', error: 'Codex needs attention' };
  const title = () => status.shared && status.state === 'connected' ? 'Codex · Shared window' : titles[status.state];
  let status = {}, projects = [], busy = false, revision = 0;

  function notice(message) {
    $('.notice').hidden = !message;
    $('.notice').textContent = message || '';
  }
  function screen(which, title) {
    $('#connection-title').textContent = title;
    for (const selector of ['.options', 'form', '.paired']) $(selector).hidden = selector !== which;
    notice('');
  }
  function render() {
    showAgents();
    if (!dialog.open) return;
    const { state, pairing, message } = status;
    if (!pairing) {
      if (form.hidden) screen('.options', 'Connect an agent');
      return;
    }
    screen('.paired', title());
    $('.paired strong').textContent = pairing.title;
    $('.paired small').textContent = pairing.cwd ?? 'No project';
    $('.paired p').textContent = access(pairing.cwd, pairing.edit);
    $('.retry').hidden = !['error', 'waiting'].includes(state);
    $('.share-chat').hidden = !status.desktop || status.shared || !pairing.thread || !['connected', 'waiting'].includes(state);
    notice(message || (status.shared ? 'Keep hypercanvas running and use the shared window for this conversation. Quit that window to return to automatic handoff.'
      : state === 'connected' && !pairing.thread && status.desktop ? 'After the first board reply, you can open this chat in a shared Codex window.' : ''));
  }
  async function request(action, params) {
    const key = recall('start-key');
    if (!key) throw Error('Open your private hypercanvas start link in this browser, then return to the board.');
    const response = await fetch(base + '/codex', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, key, ...params }) });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'Could not connect to Codex.');
    return data;
  }
  async function refresh(action) {
    if (!local || busy || !recall('start-key')) return;
    const token = ++revision;
    try {
      const result = await request(action);
      if (token === revision) { status = result; render(); }
    } catch {
      if (token === revision) { status = {}; render(); }
    }
  }
  const currentFolder = () => project.value === 'other' ? folder.value.trim() : projects[project.value].cwd;
  function permission() {
    const cwd = currentFolder();
    edit.parentElement.hidden = !cwd;
    if (!cwd) edit.checked = false;
    $('.access').textContent = access(cwd, edit.checked);
  }
  function conversations() {
    const selected = projects[project.value];
    folder.parentElement.hidden = !!selected;
    folder.required = !selected;
    edit.checked = false;
    permission();
    chat.replaceChildren(new Option('New conversation', ''));
    for (const item of selected?.chats || []) {
      const date = new Date(item.at * 1000).toLocaleDateString();
      chat.add(new Option(item.name + ' · ' + date, item.id));
    }
  }
  async function run(action, params) {
    if (busy) return;
    busy = true;
    ++revision;
    for (const el of dialog.querySelectorAll('button:not(.close), input, select')) el.disabled = true;
    notice(action === 'projects' ? 'Finding Codex conversations…' : action === 'disconnect' ? 'Disconnecting…'
      : action === 'share' ? 'Opening a separate Codex window…' : 'Connecting to Codex…');
    try {
      const result = await request(action, params);
      if (action === 'projects') {
        projects = result.projects;
        project.replaceChildren(...projects.map((p, i) => new Option(p.cwd ? p.name + ' — ' + p.cwd : p.name, i)), new Option('Enter a folder path…', 'other'));
        form.reset();
        conversations();
        screen('form', 'Connect Codex');
      } else {
        status = result;
        render();
      }
    } catch (error) { notice(error.message); }
    finally {
      busy = false;
      for (const el of dialog.querySelectorAll('button, input, select')) el.disabled = false;
    }
  }
  button.onclick = () => {
    if (!local) return copy();
    dialog.showModal();
    if (!busy) { screen('.options', 'Connect an agent'); render(); }
  };
  $('.close').onclick = () => dialog.close();
  $('.back').onclick = () => screen('.options', 'Connect an agent');
  $('#copy-agent').onclick = () => { dialog.close(); copy(); };
  $('#choose-codex').onclick = () => run('projects');
  project.onchange = conversations;
  folder.oninput = edit.onchange = permission;
  form.onsubmit = e => {
    e.preventDefault();
    run('connect', { cwd: currentFolder(), thread: chat.value, edit: edit.checked });
  };
  $('.disconnect').onclick = () => {
    if (status.shared && !confirm('Disconnecting ends the shared server. Save your work and quit the shared Codex window first. Disconnect now?')) return;
    if (status.shared || status.state !== 'working' || confirm('Disconnect and interrupt the current Codex turn?')) run('disconnect');
  };
  $('.retry').onclick = () => run('retry');
  $('.share').onclick = () => run('share');
  return { refresh, show() {
    if (!titles[status.state]) return false;
    button.className = status.state === 'connected' ? 'watching' : status.state;
    button.querySelector('.dot').hidden = false;
    button.querySelector('.what').textContent = title();
    button.setAttribute('aria-label', title() + '. Manage agent connection');
    return true;
  } };
}
