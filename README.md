# hypercanvas

An infinite canvas where people and coding agents work together. Drop in a screenshot,
pin a question to the exact spot, and get a reply right beside it. Everyone on the board
sees changes live.

![Trailhead design review with three illustrated trail cards, an interview clip, a reply from Codex and a note waiting for an agent.](docs/board.png)

## Quick start

From the project folder, run the following with **Node.js 20 or newer**. The basic board
needs no install or build step.

```sh
npm start
```

Open the **private start link** printed in the terminal to create your first board.
Keep the terminal open and press `Ctrl+C` to stop. You can also use the
[desktop launchers](docs/running.md#desktop-launchers).

By default, only your computer can reach the server. To collaborate across devices,
[host the board](docs/running.md#hosting) and share its **board link**. Anyone who
can reach that link can view and edit the board. Keep the start link to yourself.

## Try it

- Press `N` to write or dictate a note. Drop in images, video or audio.
- Press `S` and drag around related items to move them together.
- Select an item and press `R` to reply. Use **Settle** to file the thread in **History**.
- Choose **Connect an agent** to [pair local Codex](docs/codex.md) or
  [copy instructions for another agent](docs/agents.md). Select a note and choose
  **Ask an agent** to send it to the inbox.

Only connect Codex to a trusted board. Anyone who can edit it can trigger work on your account.

## Compare options

Select two or more items and choose **Compare**. Hide labels, shuffle the options
and vote across rounds in a single widget. [Agents can set up the rounds](docs/agents.md#comparisons)
and read the results after you reveal them.

![Blind vote on three trail cards with different ways to show elevation gain.](docs/comparison.png)

<details>
<summary>See the results after three rounds</summary>

![The badge design wins with 2.25 points. The selected card and a locked decision appear beside the results.](docs/results.png)

</details>

## Guides

| Guide | What’s inside |
|---|---|
| [Using the board](docs/board.md) | Shortcuts, comparisons, sections, locks, dictation and history |
| [Working with agents](docs/agents.md) | Manual setup, handoffs, pausing feedback and wake events |
| [Local Codex](docs/codex.md) | Project permissions, Git access and shared Desktop sessions |
| [Running hypercanvas](docs/running.md) | Launchers, hosting, backups, development and tests |
