[← hypercanvas](../README.md)

# Running hypercanvas

Start with the [quick start](../README.md#quick-start) for a local board.

## Desktop launchers

To start hypercanvas and open the private start link automatically, use the launcher for your system.

| System | How to start |
|---|---|
| Windows | Double-click `start.cmd` |
| macOS | Double-click `start.command` in Finder |
| Linux | Run `sh start.command` from the project folder |

If a download lost the executable permission on macOS, run `sh start.command` in Terminal
from the project folder. Keep the terminal open while using hypercanvas. Press Ctrl+C to stop it.

## Hosting

Use any host that can run a Node app or a Docker image **and keeps its files between restarts**.
Serverless hosts like Vercel or Netlify won't work, because boards are files on disk.

| Setting | What it does |
|---|---|
| `PORT` | Port to listen on. Most hosts set it. By default, setting it makes the server listen on all interfaces |
| `HOST` | Address to bind to. Set `127.0.0.1` to keep a custom port local |
| `HYPERCANVAS_DATA` | Folder for the boards. Point it at the host's permanent disk. Defaults to `data` locally or `/data` in Docker |
| `HYPERCANVAS_KEY` | Your own secret for the start link, `/start/<key>`. Without it, one is made and printed |
| `HYPERCANVAS_WAKE` | Optional [local listener](agents.md#waking-an-idle-agent) for feedback, configured per board |
| `HYPERCANVAS_CODEX` | Set to `off` to disable the local Codex picker. Use this behind a reverse proxy. |

Serve it over HTTPS, which most hosts do for you. Run one copy per data folder.

## Access and backups

- **Anyone with a board's link can see and edit it.** Treat board URLs as private.
- **Only someone with the start link can make boards,** so strangers can't fill your disk.
- **If a link gets out,** stop the server and rename the board's folder in `data` to 22 new random letters and
  numbers. The old link stops working.
- **If someone wrecks a board,** stop the server and copy a file from the board's `snapshots` folder over its
  `board.json`. There is one for every hour the board was changed.

Images, videos and sounds can be up to 25 MB each, and 500 MB per board. Back up the `data` folder regularly, including uploaded files.

## Development

For development, run `npm run dev` with Node 20.6 or newer. Save server code to
reload automatically, or type `rs` and press Enter in the terminal. hypercanvas waits
for active Codex turns to finish, then reloads with the shared Codex window still
open. Boards reconnect automatically. Refresh the browser for interface changes.
Editing board data never triggers a reload.

An open Codex connection keeps its existing connector code and permissions.
Reconnect to pick up changes to those. Ctrl+C stops the entire development
server, including the shared connection. Restart it for changes to the watcher
itself or to environment settings.

Run the test suite with `npm test`.

## Code map

| File | Responsibility |
|---|---|
| `server.js` | Starts the site |
| `src/server.js` | Pages, live updates and uploads |
| `dev.js` and `dev/` | Watch files and reload the development server |
| `src/local-agent.js` and `src/codex.js` | Pair a board with a Codex conversation and manage turns |
| `src/shared-codex.js` and `src/codex-mcp.js` | Connect Desktop and expose the board tool |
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

The handwriting is [Shantell Sans](https://github.com/arrowtype/shantell-sans),
under the SIL Open Font License.
