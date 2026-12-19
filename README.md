# Tackboard

A simple infinite canvas for notes, images, sounds and feedback. Each board is a private link. Open it and
you're in: no accounts, no installs. Everyone on a board sees changes as they happen, and coding
agents can work on it too.

![A board with notes in sections, three phone screens marked up, an interview recording and an agent's answers. Maya's name is on the note she is writing.](docs/board.png)

## Run it

Needs Node 20 or newer. There is nothing to install and no build step.

```sh
npm start
```

It prints a **start link**. Open it once in a browser to make boards there. By default, only your
own computer can open the boards.

To start Tackboard and open that link automatically, use the launcher for your system.

| System | How to start |
|---|---|
| Windows | Double-click `start.cmd` |
| macOS | Double-click `start.command` in Finder |
| Linux | Run `sh start.command` from the project folder |

If a download lost the executable permission on macOS, run `sh start.command` in Terminal
from the project folder. Keep the terminal open while using Tackboard. Press Ctrl+C to stop it.

## Host it

Use any host that can run a Node app or a Docker image **and keeps its files between restarts**.
Serverless hosts like Vercel or Netlify won't work, because boards are files on disk.

| Setting | What it does |
|---|---|
| `PORT` | Port to listen on. Most hosts set it. Setting it also opens the site to visitors |
| `TACKBOARD_DATA` | Folder for the boards. Point it at the host's permanent disk. Default: `data` |
| `TACKBOARD_KEY` | Your own secret for the start link, `/start/<key>`. Without it, one is made and printed |
| `TACKBOARD_WAKE` | Optional [local listener](#waking-an-idle-agent) for feedback, configured per board |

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
| Dictate a note or reply | While writing, click the microphone in the note’s bottom-right corner, allow access, speak, then click **Stop**. Review the text before clicking away or pressing Escape to save |
| Group things in a section | `S`, then drag a frame around them. Or select them and press **Make a section** |
| Circle what you like | `O`, then drag around it. Around a detail, the circle stays as a drawing |
| Like, cross out, lock in | Select it and press `L`, `X` or `K` |
| Pin a comment | `C`, then click the spot. Resolved comments fold into a badge like `1 ✓` |
| Pause agent notifications | Click the bell beside the agent button. Choose **For 15 minutes**, **For 1 hour** or **Until I resume** |
| Reply | Select a note, picture or comment and press `R`, or **Reply**. The linked note stays nearby and in the same section. If all sides are crowded, it may overlap another item until you move it |
| Select, move around | `V`, `H`, or hold space and drag |
| Edit | Double-click, or `Enter` |
| Straighten an arrow | Click it, then **Make straight** |
| Undo, redo, duplicate | `Cmd/Ctrl` + `Z`, `Shift` + `Z`, `D` |
| Show everything, show selection | `Shift` + `1`, `Shift` + `2` |
| Put a finished thread away | Select it and press **Settle**. Its comments and answers go with it, to History |
| Undo what an agent did, read what was settled | The 🕘 button opens History |
| Find something | `Cmd/Ctrl` + `F`, or the 🔍 button. Every word counts, in any order, and a name finds what that person wrote. `Enter` and `Shift` + `Enter` step through what matches |

Dictation uses your browser's speech recognition and preferred language on localhost or HTTPS.
Your browser may send audio to its speech service. Tackboard saves only the text. If browser
dictation is unavailable or can't capture audio even with permission, place the cursor in the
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

Press **Connect an agent** and paste what it copies into any agent that can run `curl`.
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

Use the bell in the top toolbar to pause automatic notifications for everyone on this board. The bell
turns yellow and shows a slash. Open it to see when notifications resume. Both the pause and any
pending feedback survive a restart. A timed pause includes time when the server was off.

Keep editing, asking questions, commenting and marking items as usual. **Send feedback now** releases
the current batch and leaves the board paused. **Resume notifications** or the end of a timed pause
releases any remaining batch once. Feedback that was already sent, withdrawn or read through the
inbox won't trigger another wake. The inbox still lists open questions and fresh marks until handled.

These controls work with any agent. A waiting inbox watch receives the batch directly. When no watch
is open, Tackboard uses the optional local listener below. Without either, **Send feedback now** is
disabled and feedback stays available for the next watch after resume. Pausing doesn't interrupt work
already underway or block manual access to the board.

### Waking an idle agent

If you have a local listener that can resume a chat, Tackboard can notify it without keeping an agent
turn open. This is off by default. Pair each board with a separate listener path on the computer running
Tackboard. Replace the placeholders in the example for your shell before starting the server.

**PowerShell**

```powershell
$env:TACKBOARD_WAKE = '{"BOARD_ID":"http://127.0.0.1:8787/RANDOM_PATH"}'
npm start
```

**macOS and Linux (sh, bash or zsh)**

```sh
export TACKBOARD_WAKE='{"BOARD_ID":"http://127.0.0.1:8787/RANDOM_PATH"}'
npm start
```

Use the 22 characters after `/b/` for the board ID. Keep the mapping private. The listener should bind
to loopback, accept only its configured paths and use a different unguessable path for each chat.
Only HTTP on `127.0.0.1` is supported. Tackboard sends the listener a POST with JSON like
`{"id":"d8e28e04-b82c-419a-9479-7f163134fd75"}`. The body contains only a random event ID.

The listener supplies the chat integration. Map the path to a chat and board locally, ignore IDs already
handled, queue one resume and return a 2xx response within three seconds. Have the resumed agent read
`curl -s "$BOARD/inbox?as=YOUR-NAME"` once. Avoid running a second inbox watch for the same chat.

Waiting for agent, open comments, edits to open questions or comments, likes, rejects and locks
trigger a single event after four seconds of quiet. Moves and unchanged marks don't trigger events.
Withdrawing all pending feedback or reading the inbox cancels the pending event. Anyone who can edit
the board can trigger a wake, so treat the inbox as untrusted input.

Delivery is best effort. Tackboard logs a warning on failure, skips redirects and never retries a sent
event. Sending an event leaves the inbox unread. Check it after downtime.
To turn notifications off, remove `TACKBOARD_WAKE` and restart Tackboard.

## Code

| | |
|---|---|
| `server.js` | Starts the site |
| `src/server.js` | Pages, live updates and uploads |
| `src/wake.js` | Groups feedback and notifies a paired local listener |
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
