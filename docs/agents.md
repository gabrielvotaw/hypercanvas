[← hypercanvas](../README.md)

# Working with agents

For the built-in local connector, follow the [Codex guide](codex.md).
For any agent that can run `curl`, use the manual connection below.

## Connect manually

Choose **Connect an agent → Copy instructions** (on hosted boards, just **Connect an agent**)
and paste the instructions into any agent that can run `curl`.
The link tells it how to read the board, answer your marks and watch for new ones. It sees the questions you
ask, the comments you pin, and what you like, cross out or lock in.

The button shows each agent's name and status. **Working** means it made a request in the last
two minutes. **Watching** means it's waiting for your next mark. When no agents are active, the
button shows when one last visited. Click it again to connect another agent.

Select a note and press **Ask an agent** to tag it "Waiting for agent". Those notes are the open marks
counted in the top left. Click the count to jump through them.

## Comparisons

Use the MCP board tool with command `compare` and a JSON string as its `body`.
The HTTP equivalent is `curl -s "$BOARD/compare" --data-binary @rounds.json`.
One request creates one widget and returns its ID and round count.

```json
{
  "title": "Which opening works best?",
  "blind": true,
  "shuffle": true,
  "rounds": [
    {
      "prompt": "Welcome screen",
      "options": [
        { "label": "Short", "text": "Welcome back." },
        { "label": "Direct", "text": "Pick up where you left off." },
        { "label": "Question", "text": "Ready to continue?" }
      ]
    },
    {
      "prompt": "First visit",
      "options": [
        { "label": "Short", "text": "Welcome!" },
        { "label": "Direct", "text": "Start a project." },
        { "label": "Question", "text": "What would you like to make?" }
      ]
    }
  ]
}
```

Send 1–200 rounds with 2–12 options each, up to 5 MB of comparison content.
Use a consistent, unique label for each candidate across rounds. Missing labels
default to the original position before shuffling. Prompts stay visible during
blind voting. Set either `blind` or `shuffle` to false to disable it.

Options accept `text`, `url`, `source` (an existing item ID), or `asset` (an uploaded
filename). For new media, use command `upload` with a base64 body or
`curl -s "$BOARD/upload" --data-binary @take.wav` and use the returned `asset`.
Uploads add no canvas items. With media, `text` is an optional caption.

Read `results/ID` for progress during voting and full results after reveal.
Use `results/ID?summary=1` for totals or `results/ID?round=3` for a single round.
Each ballot contains optional feedback and zero-based picks into that round's
displayed options. Empty picks mean rejection and multiple picks mean a tie.

## Handoffs and threads

For a handoff, get the section ID from `ls` and run `curl -s "$BOARD/section/ID"`. It reads the section
in board order with full notes and captions, media links, likes, crossed-out options and locked decisions.
Open and resolved comments include their text, the ID of what they're pinned to and a link to each comment.

Agents can read previous decisions with `settled`. Preview what a thread includes
with `settle/ID?dry=1` before using `settle/ID`. Use `unsettle/ID` to restore it.
You can also [review and undo agent changes](board.md#history) from the board.

## Pausing agent notifications

Use the pause button in the top toolbar to pause automatic notifications for everyone on this board.
The button turns yellow and shows a play icon. Open it to check the timer, resume notifications
or send a batch while staying paused. Both the pause and any
pending feedback survive a restart. A timed pause includes time when the server was off.

Keep editing, asking questions, commenting and marking items as usual. **Send feedback now** releases
the current batch and leaves the board paused. **Resume notifications** or the end of a timed pause
releases any remaining batch once. Feedback that was already sent, withdrawn or read through the
inbox won't trigger another wake. The inbox still lists open questions and fresh marks until handled.

These controls work with any agent. A waiting inbox watch receives the batch directly.
Otherwise, hypercanvas uses the local Codex connection or a configured listener.
If there’s no way to deliver a batch, **Send feedback now** is disabled. Feedback
remains available in the inbox. Pausing leaves manual access and active work alone.

## Waking an idle agent

Setting `HYPERCANVAS_WAKE` disables the built-in Codex connector.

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
