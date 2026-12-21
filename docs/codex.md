[← hypercanvas](../README.md)

# Local Codex

This integration runs on loopback only. It is disabled when [a local wake listener](agents.md#waking-an-idle-agent) is configured.
The default mode works without a separate launcher or Desktop window.

Connecting authorizes Codex to read and edit this board. Pending feedback can start a turn
immediately. Anyone able to edit the board can trigger work using your Codex account. Use this
only on a trusted local board. There are no per-person queues. The connector uses Codex's
experimental app server and tool events. hypercanvas never approves commands on your behalf.

## Connect

1. Install the [Codex CLI](https://developers.openai.com/codex/cli/) and sign in. On Windows,
   hypercanvas also checks the installed Codex Desktop app if the CLI isn't on your PATH.
2. Open the private start link printed by hypercanvas once in this browser, then open your board.
3. Choose **Connect an agent → Codex**. Leave **No project** selected to start a standalone
   conversation or continue an existing one. Codex uses a temporary working folder in read-only
   mode and can still update the board. To work on project files, select a project or enter a
   full folder path. Enable **Allow changes to project files** only if you want Codex to edit them.
4. Click **Connect**. Ask a question with **Ask an agent**. Codex can read the inbox and
   reply directly on this board. The pause button controls automatic notifications and manual batches.

See [Pausing agent notifications](agents.md#pausing-agent-notifications) to batch feedback.

## Project permissions

When a project is connected, hypercanvas requests network access for Codex commands
automatically, including access to local services, other reachable devices and the
internet. This applies to existing pairings and read-only projects too. Project file
edits still require **Allow changes to project files**. With **No project**, board
turns keep command networking off. Your system or organization can still restrict access.

## Git and GitHub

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

## Switching between the board and Desktop

hypercanvas keeps one chat per board, with its pairing in the board's private data folder.
After a server restart, opening the board in the start-link browser restores the connection.
When the toolbar says **Codex ready**, you can use the same chat in Codex Desktop. hypercanvas
releases it after each turn. If Desktop shows a lock after a board reply, click **Retry** there.
If Desktop holds the chat when feedback arrives, hypercanvas keeps it pending and retries at
intervals of up to a minute. Close the chat in Desktop (quit Desktop if needed) to release it.
Choose **Retry** on the board to check immediately. While paused, a blocked manual send waits
for you to retry or resume. **Disconnect** removes the pairing. Closing a browser tab leaves it paired.

## Shared Desktop window (experimental, Windows)

Install Codex Desktop and run `npm install` in the hypercanvas folder once for the optional
WebSocket dependency. Start hypercanvas normally and connect a conversation. For a new
conversation, wait for its first board reply.

1. Release the conversation in the original Desktop window. You may need to quit Desktop
   once if it keeps the chat open.
2. Click the Codex status on the board and choose **Open shared Codex window**.
3. Use that window for this chat. Both clients use the same conversation and history.
   Feedback arriving during a Desktop turn waits until the turn finishes.

To add another board, connect it to a **different conversation** and choose
**Open shared Codex window** on that board too. Open the chat from the board
first so hypercanvas can attach the right board tool. Switch conversations in
the shared window's sidebar. Each board keeps its own project permissions and
feedback queue. You can work in one chat while another handles feedback.

Disconnecting one board leaves the others connected. Disconnecting the last
board ends the shared server. Quit the shared window to return all its boards
to automatic handoff. Keep hypercanvas running while the window is open.
After a full server restart, reopen shared mode for each board.

This opens a separate Desktop profile, so preferences and Desktop-specific tools may differ.
The connection uses the installed Windows app's experimental WebSocket support and may
change with Codex updates. The app server requires a session token. A loopback relay
accepts Desktop connections on a random private path and rejects browser origins.
Keep the relay URL private.
