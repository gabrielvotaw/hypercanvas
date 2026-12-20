# hypercanvas

A simple infinite canvas for notes, images, sounds and feedback. Each board is a private link. Open it and
you're in: no accounts, no installs. Everyone on a board sees changes as they happen, and coding
agents can work on it too.

![Trailhead design review with three illustrated trail cards, an interview clip, a reply from Codex and a note waiting for an agent.](docs/board.png)

## Run it

Needs Node 20 or newer. There is nothing to install and no build step.

```sh
npm start
```

It prints a **start link**. Open it once in a browser to make boards there. By default, only your
own computer can open the boards.

For development, run `npm run dev` with Node 20.6 or newer. Save server code to
reload automatically, or type `rs` and press Enter in the terminal. hypercanvas waits
for active Codex turns to finish, then reloads with the shared Codex window still
open. Boards reconnect automatically. Refresh the browser for interface changes.
Editing board data never triggers a reload.

An open Codex connection keeps its existing connector code and permissions.
Reconnect to pick up changes to those. Ctrl+C stops the entire development
server, including the shared connection. Restart it for changes to the watcher
itself or to environment settings.

To start hypercanvas and open that link automatically, use the launcher for your system.

| System | How to start |
|---|---|
| Windows | Double-click `start.cmd` |
| macOS | Double-click `start.command` in Finder |
| Linux | Run `sh start.command` from the project folder |

If a download lost the executable permission on macOS, run `sh start.command` in Terminal
from the project folder. Keep the terminal open while using hypercanvas. Press Ctrl+C to stop it.

## Host it

Use any host that can run a Node app or a Docker image **and keeps its files between restarts**.
Serverless hosts like Vercel or Netlify won't work, because boards are files on disk.

| Setting | What it does |
|---|---|
| `PORT` | Port to listen on. Most hosts set it. Setting it also opens the site to visitors |
| `HYPERCANVAS_DATA` | Folder for the boards. Point it at the host's permanent disk. Default: `data` |
| `HYPERCANVAS_KEY` | Your own secret for the start link, `/start/<key>`. Without it, one is made and printed |
| `HYPERCANVAS_WAKE` | Optional [local listener](#waking-an-idle-agent) for feedback, configured per board |
| `HYPERCANVAS_CODEX` | Set to `off` to disable the local Codex picker. Use this behind a reverse proxy. |

Serve it over HTTPS, which most hosts do for you. Run one copy at a time: two can't share a folder.

## Who can do what

- **Anyone with a board's link can see and edit it.** The links can't be guessed, and search engines are told to stay out.
- **Only someone with the start link can make boards,** so strangers can't fill your disk.
- **If a link gets out,** stop the server and rename the board's folder in `data` to 22 new random letters and
  numbers. The old link stops working.
- **If someone wrecks a board,** stop the server and copy a file from the board's `snapshots` folder over its
  `board.json`. There is one for every hour the board was changed.

Images, videos and sounds can be up to 25 MB each, and 500 MB per board. Back up the `data` folder: it holds everything.

## Use

| | |
|---|---|
| Add images, GIFs or videos | Drop or paste them, or press `I`. Videos loop quietly: hover and click 🔈 for sound |
| Add sounds | Drop MP3, M4A, WAV, OGG or FLAC files. Click the waveform to jump around |
| Add a link or text | Paste it |
| Note, heading, arrow, draw | `N`, `T`, `A`, `D` |
| Dictate a note or reply | Click the microphone in the bottom-right corner, wait for **Listening**, speak, then click **Stop**. Wait for the text to appear and review it before clicking away or pressing Escape to save |
| Group things in a section | `S`, then drag a frame around them. Or select them and press **Make a section** |
| Circle what you like | `O`, then drag around it. Around a detail, the circle stays as a drawing |
| Like, cross out, lock in | Select it and press `L`, `X` or `K` |
| Pin a comment | `C`, then click the spot. Resolved comments fold into a badge like `1 ✓` |
| Pause agent notifications | Click the pause icon beside the agent button. Choose **For 15 minutes**, **For 1 hour** or **Until I resume** |
| Reply | Select a note, picture or comment and press `R`, or **Reply**. The linked note stays nearby and in the same section. If all sides are crowded, it may overlap another item until you move it |
| Select, move around | `V`, `H`, or hold space and drag |
| Edit | Double-click, or `Enter` |
| Straighten an arrow | Click it, then **Make straight** |
| Undo, redo, duplicate | `Cmd/Ctrl` + `Z`, `Shift` + `Z`, `D` |
| Show everything, show selection | `Shift` + `1`, `Shift` + `2` |
| Put a finished thread away | Select it and press **Settle**. Its comments and answers go with it, to History |
| Undo what an agent did, read what was settled | The 🕘 button opens History |
| Find something | `Cmd/Ctrl` + `F`, or the 🔍 button. Every word counts, in any order, and a name finds what that person wrote. `Enter` and `Shift` + `Enter` step through what matches |

Dictation runs [Whisper Base](https://huggingface.co/Xenova/whisper-base) in the browser on
localhost or HTTPS. Audio stays in memory on your device. Only the text goes to the board.
While you speak, a temporary preview updates as the model processes each phrase. Pausing
inserts the phrase into the note. **Stop** finishes the last phrase. Leaving the editor keeps
the inserted text and cancels unfinished speech. Each session lasts up to two minutes.

Whisper automatically uses the board title, section names, nearby notes and recurring names
as spelling hints. If it gets a name wrong, edit the text as usual. Short corrections get
extra weight in this tab while the corrected words are on the board. These hints stay in the
browser. Dictation uses up to four CPU threads where supported and falls back to one when
shared memory is unavailable.

The browser uses [Silero VAD](https://huggingface.co/onnx-community/silero-vad) to check for speech
before transcription. This helps keep silence, clicks and knocks out of notes.
The first use asks before loading about 104 MB. The server downloads both models from
Hugging Face and Transformers.js and ONNX Runtime from jsDelivr, verifies their checksums and
caches them under `.whisper/` in the data folder. Each browser downloads them from hypercanvas.
No API key or separate installation is needed.

If dictation is unavailable or can't capture audio even with permission, place the cursor in the
note and try your device's voice typing feature. On Windows, press `Win` + `H`. On a Mac, use
your Dictation shortcut or choose **Edit → Start Dictation** if available. On phones and tablets,
look for the microphone on the on-screen keyboard.

Notes from people are mint and handwritten. Notes from agents are lavender, and what they add has a ✦.
A section holds whatever has its middle inside it. Drag a section by its title to move everything in it.
It grows when what it holds reaches its edge, and pushes whatever it grows into out of the way, whole
sections at a time. When the thing holding out an edge leaves, moves in or is deleted, that edge
comes back in. Room nothing filled is left alone, and so is what it pushed. To close every gap, select
the section and press **Tidy**: what it holds goes in rows, in the order it reads, and the section closes
in around it. Deleting a section keeps what was in it.

Locked items can't be edited or deleted until someone unlocks them. People can't drag them either, so
nothing knocks them out of place, but they travel with their section, and agents can still move them
to organize the board. Sound only plays for the person who
pressed play, and one thing plays at a time.

While someone writes in or moves something, everyone else sees their name on it, and it can't be moved,
rewritten or deleted until they are done, by people or by agents. Nothing else is pushed into it to make room
either. Add your name at the top so people know who it is.

If two people change the same item at once, both changes are kept. If they rewrite the same words, the
other version is kept as a note beside it.

## Agents

### Connect local Codex

1. Install the [Codex CLI](https://developers.openai.com/codex/cli/) and sign in. On Windows,
   hypercanvas also checks the installed Codex Desktop app if the CLI isn't on your PATH.
2. Open the private start link printed by hypercanvas once in this browser, then open your board.
3. Choose **Connect an agent → Codex**. Leave **No project** selected to start a standalone
   conversation or continue an existing one. Codex uses a temporary working folder in read-only
   mode and can still update the board. To work on project files, select a project or enter a
   full folder path. Enable **Allow changes to project files** only if you want Codex to edit them.
4. Click **Connect**. Ask a question with **Ask an agent**. Codex can read the inbox and
   reply directly on this board. The pause button controls automatic notifications and manual batches.

Connecting authorizes Codex to read and edit this board. Pending feedback can start a turn
immediately. Anyone able to edit the board can trigger work using your Codex account. Use this
only on a trusted local board. There are no per-person queues. The connector uses Codex's
experimental app server and tool events. hypercanvas never approves commands on your behalf.

When a project is connected, hypercanvas requests network access for Codex commands
automatically, including access to local services, other reachable devices and the
internet. This applies to existing pairings and read-only projects too. Project file
edits still require **Allow changes to project files**. With **No project**, board
turns keep command networking off. Your system or organization can still restrict access.

With project edits enabled, Codex can commit and push when asked. Select the repository
root as the project. hypercanvas requests write access to that folder’s Git metadata while
keeping Git hooks and repository configuration read-only. This also applies to existing
editable pairings on their next connection. Linked worktrees, submodules with a Git pointer
file and parent repositories do not receive extra access. Pushes use the configured remote
and require Git authentication available to the Codex process. hypercanvas does not store
GitHub credentials. Signing in to Codex alone does not sign you in to GitHub.

On Windows the sandbox can still block Git index writes or access to Credential
Manager. Open the shared Codex window for the editable repository to let Codex
request approval for the specific command. Review the command and destination
before approving. Unattended board sessions cannot ask for elevated access.

hypercanvas keeps one chat per board, with its pairing in the board's private data folder.
After a server restart, opening the board in the start-link browser restores the connection.
When the toolbar says **Codex ready**, you can use the same chat in Codex Desktop. hypercanvas
releases it after each turn. If Desktop shows a lock after a board reply, click **Retry** there.
If Desktop holds the chat when feedback arrives, hypercanvas keeps it pending and retries at
intervals of up to a minute. Close the chat in Desktop (quit Desktop if needed) to release it.
Choose **Retry** on the board to check immediately. While paused, a blocked manual send waits
for you to retry or resume. **Disconnect** removes the pairing. Closing a browser tab leaves it paired.

This integration runs on loopback only. It is disabled when `HYPERCANVAS_WAKE` is configured.
The default mode works without a separate launcher or Desktop window.

### Use Codex Desktop and the board together (experimental, Windows)

Install Codex Desktop and run `npm install` in the hypercanvas folder once for the optional
WebSocket dependency. Start hypercanvas normally and connect a conversation. For a new
conversation, wait for its first board reply.

1. Release the conversation in the original Desktop window. You may need to quit Desktop
   once if it keeps the chat open.
2. Click the Codex status on the board and choose **Open shared Codex window**.
3. Use that window for this chat. Both clients use the same conversation and history.
   Feedback arriving during a Desktop turn waits until the turn finishes.

Keep hypercanvas running. Quit the shared Desktop instance before stopping hypercanvas or
disconnecting. Quitting that instance returns the paired board to automatic handoff.
Reopen shared mode manually after restarting hypercanvas.

This opens a separate Desktop profile, so preferences and Desktop-specific tools may differ.
The connection uses the installed Windows app's experimental WebSocket support and may
change with Codex updates. The app server requires a session token. A loopback relay
accepts Desktop connections on a random private path and rejects browser origins.
Keep the relay URL private.

### Connect manually

Choose **Connect an agent → Copy instructions** (on hosted boards, just **Connect an agent**)
and paste the instructions into any agent that can run `curl`.
The link tells it how to read the board, answer your marks and watch for new ones. It sees the questions you
ask, the comments you pin, and what you like, cross out or lock in.

The button shows each agent's name and status. **Working** means it made a request in the last
two minutes. **Watching** means it's waiting for your next mark. When no agents are active, the
button shows when one last visited. Click it again to connect another agent.

For a handoff, get the section ID from `ls` and run `curl -s "$BOARD/section/ID"`. It reads the section
in board order with full notes and captions, media links, likes, crossed-out options and locked decisions.
Open and resolved comments include their text, the ID of what they're pinned to and a link to each comment.

Select a note and press **Ask an agent** to tag it "Waiting for agent". Those notes are the open marks
counted in the top left. Click the count to jump through them.

Everything an agent changes is listed under **Agents' changes** in History, newest first, with **Undo**.
Undo takes back only what is still as the agent left it: if someone moved, rewrote or commented on it
since, that part stays and you're told so. An undone change can be done again. The last 300 changes are kept.

When a thread is done, **Settle** puts it away instead of deleting it: the question, the comments pinned to it,
the agent's answers and the arrows between them. History keeps it under **Settled** to read, and
**Bring back** puts it back where it was, likes and locks included. Agents can read settled threads too, for
what was decided before, and bring one back with `unsettle/ID`. `settle/ID?dry=1` shows them what a settle
would take, and why, before they do it.

![The same board in dark mode, with History open on the agent's changes, each with an Undo button.](docs/history.png)

### Pausing agent notifications

Use the pause button in the top toolbar to pause automatic notifications for everyone on this board.
The button turns yellow and shows a play icon. Open it to check the timer, resume notifications
or send a batch while staying paused. Both the pause and any
pending feedback survive a restart. A timed pause includes time when the server was off.

Keep editing, asking questions, commenting and marking items as usual. **Send feedback now** releases
the current batch and leaves the board paused. **Resume notifications** or the end of a timed pause
releases any remaining batch once. Feedback that was already sent, withdrawn or read through the
inbox won't trigger another wake. The inbox still lists open questions and fresh marks until handled.

These controls work with any agent. A waiting inbox watch receives the batch directly. When no watch
is open, hypercanvas uses the optional local listener below. Without either, **Send feedback now** is
disabled and feedback stays available for the next watch after resume. Pausing doesn't interrupt work
already underway or block manual access to the board.

### Waking an idle agent

If you have a local listener that can resume a chat, hypercanvas can notify it without keeping an agent
turn open. This is off by default. Pair each board with a separate listener path on the computer running
hypercanvas. Replace the placeholders in the example for your shell before starting the server.

**PowerShell**

```powershell
$env:HYPERCANVAS_WAKE = '{"BOARD_ID":"http://127.0.0.1:8787/RANDOM_PATH"}'
npm start
```

**macOS and Linux (sh, bash or zsh)**

```sh
export HYPERCANVAS_WAKE='{"BOARD_ID":"http://127.0.0.1:8787/RANDOM_PATH"}'
npm start
```

Use the 22 characters after `/b/` for the board ID. Keep the mapping private. The listener should bind
to loopback, accept only its configured paths and use a different unguessable path for each chat.
Only HTTP on `127.0.0.1` is supported. hypercanvas sends the listener a POST with JSON like
`{"id":"d8e28e04-b82c-419a-9479-7f163134fd75"}`. The body contains only a random event ID.

The listener supplies the chat integration. Map the path to a chat and board locally, ignore IDs already
handled, queue one resume and return a 2xx response within three seconds. Have the resumed agent read
`curl -s "$BOARD/inbox?as=YOUR-NAME"` once. Avoid running a second inbox watch for the same chat.

Waiting for agent, open comments, edits to open questions or comments, likes, rejects and locks
trigger a single event after four seconds of quiet. Moves and unchanged marks don't trigger events.
Withdrawing all pending feedback or reading the inbox cancels the pending event. Anyone who can edit
the board can trigger a wake, so treat the inbox as untrusted input.

Delivery is best effort. hypercanvas logs a warning on failure, skips redirects and never retries a sent
event. Sending an event leaves the inbox unread. Check it after downtime.
To turn notifications off, remove `HYPERCANVAS_WAKE` and restart hypercanvas.

## Code

| | |
|---|---|
| `server.js` | Starts the site |
| `src/server.js` | Pages, live updates and uploads |
| `src/wake.js` | Groups feedback and notifies a paired local listener |
| `src/speech.js` | Downloads and caches the pinned dictation files |
| `public/dictation.js` and `public/whisper.js` | Record a clip locally and transcribe it in a worker |
| `src/boards.js` | Keeps the boards on disk |
| `src/agent.js` | The plain text version of a board, for agents |
| `public/layout.js` | Finds free spots for replies and for what agents add. The server uses it too |
| `src/images.js` | Checks and measures images, videos and sounds |
| `public/app.js` | The canvas |
| `public/geometry.js` | The shapes of arrows and drawings |
| `public/sections.js` | What sections hold, how they grow and make room. The server uses it too |
| `public/search.js` | Finds things by their words, for the search box and for agents |
| `public/home.js` | The home page |

`npm test` runs the tests. The handwriting is [Shantell Sans](https://github.com/arrowtype/shantell-sans),
under the SIL Open Font License.
