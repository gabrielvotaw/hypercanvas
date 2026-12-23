// The canvas owns geometry. Only the mounted widget requests its current round.
export function comparison(base, recall, remember, hush, name, onSave, toast) {
  const dialog = document.querySelector('#comparison');
  const session = dialog.querySelector('.session');
  const title = dialog.querySelector('h2');
  const key = 'voter:' + base;
  const token = recall(key) || Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  remember(key, token);
  const headers = { 'X-Voter': token };
  const endpoint = base + '/comparison';
  const widgets = new Map();

  function el(parent, tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    parent.append(node);
    return node;
  }
  function button(parent, label, click, style) {
    const b = el(parent, 'button', label, style);
    b.onclick = click;
    return b;
  }
  function stop(root) {
    for (const media of root.querySelectorAll('audio,video')) media.pause();
  }
  async function request(body, round) {
    const query = typeof body === 'string' ? '?id=' + encodeURIComponent(body) + (round == null ? '' : '&round=' + round) : '';
    const res = await fetch(endpoint + query,
      typeof body === 'string' ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data;
  }
  dialog.querySelector('.close').onclick = () => dialog.close();

  function setup(ids) {
    if (ids.length > 12) return toast('Choose up to 12 items to compare.');
    title.textContent = 'Compare ' + ids.length + ' items';
    session.replaceChildren();
    const question = el(session, 'input');
    question.placeholder = 'What are you deciding? (optional)';
    question.setAttribute('aria-label', 'Comparison question');
    question.maxLength = 100;
    function option(text, checked) {
      const label = el(session, 'label');
      const input = el(label, 'input');
      input.type = 'checkbox';
      input.checked = checked;
      label.append(text);
      return input;
    }
    const blind = option('Hide authors, captions and link titles', true);
    const shuffle = option('Shuffle options', true);
    const pairs = ids.length > 2 ? option('Compare in pairs', false) : null;
    const row = el(session, 'label', 'Show each matchup');
    const passes = el(row, 'select');
    for (const n of [1, 2, 3]) el(passes, 'option', ['Once', 'Twice', 'Three times'][n - 1]).value = n;
    el(session, 'p', 'Anyone on the board can vote. The originals stay on the canvas.', 'hint');
    const error = el(session, 'div');
    error.role = 'alert';
    const start = button(session, '', async () => {
      start.disabled = true;
      try {
        const result = await request({ action: 'start', ids, by: name(), title: question.value,
          blind: blind.checked, shuffle: shuffle.checked, passes: +passes.value, pairwise: !!pairs?.checked });
        dialog.close();
        onSave(result.id);
      } catch (err) { error.textContent = err.message; }
      finally { start.disabled = false; }
    }, 'primary');
    function count() {
      const total = (pairs?.checked ? ids.length * (ids.length - 1) / 2 : 1) * passes.value;
      start.textContent = 'Add to canvas · ' + total + (total === 1 ? ' round' : ' rounds');
    }
    passes.onchange = count;
    if (pairs) pairs.onchange = count;
    count();
    dialog.showModal();
    question.focus();
  }

  function preview(card, item, label) {
    if (item.asset) {
      const kind = /\.(mp4|webm)$/.test(item.asset) ? 'video' : /\.(mp3|m4a|wav|ogg|flac|weba)$/.test(item.asset) ? 'audio' : 'img';
      const media = el(card, kind);
      media.alt = label;
      media.draggable = false;
      media.setAttribute('aria-label', label);
      media.controls = true;
      media.playsInline = true;
      media.preload = 'metadata';
      media.onplay = () => hush(media);
      media.src = base + '/assets/' + item.asset;
    }
    if (item.url) {
      const link = el(card, 'a', item.url);
      link.href = item.url;
      link.target = '_blank';
      link.rel = 'noreferrer';
    }
    if (item.text) el(card, 'div', item.text, 'sample');
  }

  const letter = i => String.fromCharCode(65 + i);
  const description = o => [o.label, o.by, o.source].filter(Boolean).join(' · ');

  function ballot(root, state, send, drafts, navigate) {
    const past = state.round < state.current;
    const readOnly = past && !state.mine;
    const draft = drafts.get(state.round);
    const scroll = el(root, 'div', '', 'round-body');
    if (state.prompt) el(scroll, 'strong', state.prompt);
    const grid = el(scroll, 'div', '', 'candidates');
    const controls = el(root, 'div', '', 'ballot');
    const choices = new Set(draft?.picks ?? state.mine?.picks);
    let reject = draft?.reject ?? (state.mine?.picks.length === 0);
    const buttons = state.options.map((item, i) => {
      const card = el(grid, 'article');
      const label = state.blind ? letter(i) : letter(i) + ' · ' + description(item);
      const pick = button(card, label, () => {
        reject = false;
        if (choices.has(i)) choices.delete(i);
        else choices.add(i);
        update();
      });
      pick.disabled = readOnly;
      preview(card, item, label);
      card.onclick = e => { if (!e.target.closest('button, audio, video, a') && !getSelection().toString()) pick.click(); };
      return pick;
    });
    const info = el(controls, 'div', '', 'hint');
    const feedback = el(controls, 'textarea');
    feedback.rows = 1;
    feedback.maxLength = 1000;
    feedback.placeholder = 'Feedback for this round (optional)';
    feedback.setAttribute('aria-label', 'Round feedback');
    feedback.value = draft?.feedback ?? state.mine?.feedback ?? '';
    feedback.hidden = readOnly;
    feedback.oninput = () => update();
    const footer = el(controls, 'footer');
    const no = button(footer, 'Reject all', () => { reject = !reject; choices.clear(); update(); });
    no.hidden = readOnly;
    const count = el(footer, 'output');
    const submit = button(footer, '', () => {
      if (past && (readOnly || unchanged())) navigate(state.round + 1);
      else if (unchanged()) send('next');
      else send(past ? 'revise' : 'vote', { picks: [...choices], feedback: feedback.value.trim() });
    }, 'primary');
    function unchanged() {
      const vote = state.mine;
      return vote && (reject || choices.size) && vote.picks.length === choices.size &&
        vote.picks.every(i => choices.has(i)) && vote.feedback === feedback.value.trim();
    }
    function update(next) {
      if (next) state = next;
      if (!readOnly) {
        if (unchanged()) drafts.delete(state.round);
        else drafts.set(state.round, { picks: [...choices], reject, feedback: feedback.value });
      }
      buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(choices.has(i))));
      no.setAttribute('aria-pressed', String(reject));
      count.textContent = state.count + (state.count === 1 ? ' vote' : ' votes');
      submit.disabled = !readOnly && !reject && !choices.size;
      if (past) {
        submit.textContent = readOnly || unchanged() ? 'Next round' : 'Update vote';
        info.textContent = readOnly ? 'No editable vote from this browser.' :
          unchanged() ? 'Vote saved. You can still make changes.' : 'Update your vote to save your changes.';
        return;
      }
      submit.textContent = unchanged() ? (state.round + 1 === state.total ? 'Reveal results' : 'Next round')
        : state.mine ? 'Update vote' : choices.size > 1 ? 'Vote for tie' : 'Vote';
      info.textContent = unchanged() ? 'Vote saved. Advance when everyone has voted.' : 'Pick one option or several for a tie.';
    }
    update();
    return update;
  }

  function results(root, state, send) {
    const scroll = el(root, 'div', '', 'round-body');
    el(scroll, 'strong', state.outcome);
    for (const row of state.rows) {
      const line = el(scroll, 'div', '', 'score');
      el(line, 'b', row.label);
      el(line, 'span', 'Wins ' + row.wins + ' · Ties ' + row.ties + ' · Losses ' + row.losses + ' · Rejected ' + row.rejected, 'hint');
      el(line, 'b', +row.points.toFixed(3) + ' pts');
    }
    el(scroll, 'p', 'One point per round, split by vote share. Ties split a vote. Rejections give no points.', 'hint');
    state.rounds.forEach(({ options, prompt, ballots }, n) => {
      const details = el(scroll, 'details');
      el(details, 'summary', 'Round ' + (n + 1) + (prompt ? ' · ' + prompt : '') + ' · ' +
        options.map((o, i) => letter(i) + ' = ' + description(o)).join(', '));
      details.ontoggle = () => {
        if (!details.open) { stop(details); return; }
        if (details.querySelector('article')) return;
        const grid = el(details, 'div', '', 'candidates');
        options.forEach((o, i) => {
          const card = el(grid, 'article');
          el(card, 'b', letter(i) + ' · ' + description(o));
          preview(card, o, o.label);
        });
        for (const { picks, feedback } of ballots) {
          el(details, 'p', (picks.map(i => options[i].label).join(' = ') || 'Rejected all') + (feedback ? ' — ' + feedback : ''));
        }
      };
    });
    button(el(root, 'footer'), 'Save summary note', () => send('save', { by: name() }));
  }

  function mount(parent, id) {
    const expand = button(parent, 'Expand', showLarge, 'expand');
    const progress = el(parent, 'div', '', 'progress');
    const back = button(progress, 'Back', () => navigate(round - 1));
    back.insertAdjacentHTML('afterbegin', '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12H4m7-7-7 7 7 7"/></svg>');
    const next = button(progress, 'Next', () => navigate(round + 1));
    next.insertAdjacentHTML('beforeend', '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>');
    const position = el(progress, 'span');
    const resume = button(progress, 'Current round', () => navigate(null));
    back.hidden = next.hidden = resume.hidden = true;
    const root = el(parent, 'div', '', 'review');
    const large = el(parent, 'dialog', '', 'large-comparison');
    const header = el(large, 'header');
    const heading = el(header, 'strong');
    heading.id = 'comparison-title-' + id;
    large.setAttribute('aria-labelledby', heading.id);
    button(header, 'Close', () => large.close());
    // Move the existing nodes synchronously so drafts and playback survive. Chromium's
    // moveBefore can leave native media controls blank after a dialog transition.
    function moveControls(target, before) {
      target.insertBefore(progress, before);
      target.insertBefore(root, before);
    }
    function showLarge() {
      heading.textContent = parent.querySelector('.words').textContent;
      moveControls(large, null);
      large.showModal();
    }
    large.onclose = () => {
      moveControls(parent, large);
      expand.focus({ preventScroll: true });
    };
    large.onpointerdown = large.ondblclick = large.onkeydown = e => e.stopPropagation();
    large.onwheel = e => e.stopPropagation();
    const drafts = new Map();
    let round, current, reviewing = null, sequence = 0, update, pending = false;
    function navigate(target) {
      if (pending) return;
      reviewing = target === current ? null : target;
      refresh();
    }
    async function refresh() {
      const n = ++sequence;
      try {
        const state = await request(id, reviewing);
        if (sequence !== n || !root.isConnected) return;
        current = state.current;
        back.hidden = !state.options || state.round === 0;
        next.hidden = resume.hidden = !state.options || state.round === current;
        if (!resume.hidden) resume.textContent = 'Current round (' + (current + 1) + ')';
        if (round === state.round) { update?.(state); return; }
        round = state.round;
        stop(root);
        root.replaceChildren();
        position.textContent = state.options ? 'Round ' + (round + 1) + ' of ' + state.total + (state.blind ? ' · Blind' : '') :
          'Results · ' + state.total + (state.total === 1 ? ' round' : ' rounds');
        progress.style.setProperty('--progress', (100 * round / state.total) + '%');
        update = state.options ? ballot(root, state, send, drafts, navigate) : results(root, state, send);
      } catch (err) {
        if (sequence !== n || !root.isConnected) return;
        if (round === undefined) {
          root.replaceChildren();
          button(root, 'Retry loading comparison', refresh);
        } else if (reviewing !== (round === current ? null : round)) {
          reviewing = round === current ? null : round;
          position.textContent = 'Could not load round. Try again.';
        }
      }
    }
    async function send(action, extra = {}) {
      if (pending) return;
      pending = true;
      try {
        const response = await request({ action, id, round, ...extra });
        if (response.saved) {
          if (large.open) large.close();
          onSave(response.saved);
        }
      } catch (err) {
        if (large.open) large.close();
        toast(err.message);
      }
      finally { await refresh(); pending = false; }
    }
    widgets.set(id, refresh);
    refresh();
  }

  function refresh(event) {
    if (event.type === 'comparison') widgets.get(JSON.parse(event.data))?.();
    else for (const reload of widgets.values()) reload();
  }
  return { setup, mount, refresh, unmount(parent, id) { stop(parent); widgets.delete(id); } };
}
