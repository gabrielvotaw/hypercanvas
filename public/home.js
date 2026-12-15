const $ = (sel) => document.querySelector(sel);
const recall = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const remember = (key, value) => { try { localStorage.setItem(key, value); } catch { /* storage is off */ } };

// Opening the start link once lets this browser make boards from then on.
const given = /^\/start\/([^/]+)/.exec(location.pathname)?.[1];
if (given) { remember('start-key', decodeURIComponent(given)); history.replaceState(null, '', '/'); }
const key = given ? decodeURIComponent(given) : recall('start-key');
const lost = location.pathname.startsWith('/b/');

$('#intro').textContent = lost ? "There's no board at this link. Check that you copied all of it."
  : key ? 'Make a board, then send its link to anyone who should be on it.'
    : "Open a board with the link you were sent.";
$('#new').hidden = !key || lost;

function problem(text) { $('#problem').textContent = text; $('#problem').hidden = !text; }
$('#new').onsubmit = async (e) => {
  e.preventDefault();
  problem('');
  try {
    const res = await fetch('/boards', { method: 'POST', body: JSON.stringify({ name: new FormData(e.target).get('name'), key }) });
    const data = await res.json();
    if (!res.ok) return problem(`The board wasn't made: ${data.error}.`);
    location.href = `/b/${data.id}`;
  } catch { problem("The board wasn't made, because there's no connection. Try again."); }
};

let boards = [];
try { boards = JSON.parse(recall('boards')) ?? []; } catch { /* start over */ }
function list() {
  $('#recent').hidden = !boards.length;
  $('#recent ul').replaceChildren(...boards.map((board) => {
    const row = document.createElement('li'), link = document.createElement('a'), forget = document.createElement('button');
    link.href = board.path; link.textContent = board.name;
    forget.textContent = 'Remove'; forget.title = 'Remove from this list. The board itself stays.';
    forget.onclick = () => { boards = boards.filter((b) => b !== board); remember('boards', JSON.stringify(boards)); list(); };
    row.append(link, forget);
    return row;
  }));
}
list();
