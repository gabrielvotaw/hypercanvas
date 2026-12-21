[← hypercanvas](../README.md)

# Using the board

Notes from people are mint and handwritten. Notes from agents are lavender, and what they add has a ✦.
Click the hypercanvas icon beside the board name to return to your recent boards.

## Shortcuts and controls

| Action | How |
|---|---|
| Add images, GIFs or videos | Drop or paste them, or press `I`. Videos loop muted. Hover and click 🔈 for sound |
| Add sounds | Drop MP3, M4A, WAV, OGG or FLAC files. Click the waveform to jump around |
| Add a link or text | Paste it |
| Note, heading, arrow, draw | `N`, `T`, `A`, `D` |
| [Dictate a note or reply](#dictation) | Click the microphone in the bottom-right corner, wait for **Listening**, speak, then click **Stop**. Wait for the text to appear and review it before clicking away or pressing Escape to save |
| Group things in a section | `S`, then drag a frame around them. Or select them and press **Make a section** |
| Circle what you like | `O`, then drag around it. Around a detail, the circle stays as a drawing |
| Like, cross out, lock in | Select it and press `L`, `X` or `K` |
| Pin a comment | `C`, then click the spot. Resolved comments fold into a badge like `1 ✓` |
| [Pause agent notifications](agents.md#pausing-agent-notifications) | Click the pause icon beside the agent button. Choose **For 15 minutes**, **For 1 hour** or **Until I resume** |
| Reply | Select a note, picture or comment and press `R`, or **Reply**. The linked note stays nearby and in the same section. If all sides are crowded, it may overlap another item until you move it |
| Select, move around | `V`, `H`, or hold space and drag |
| Edit | Double-click, or `Enter` |
| Straighten an arrow | Click it, then **Make straight** |
| Undo, redo, duplicate | `Cmd/Ctrl + Z`, `Cmd/Ctrl + Shift + Z`, `Cmd/Ctrl + D` |
| Show everything, show selection | `Shift` + `1`, `Shift` + `2` |
| Put a finished thread away | Select it and press **Settle**. Its comments and answers go with it, to History |
| Undo what an agent did, read what was settled | The 🕘 button opens History |
| Find something | `Cmd/Ctrl` + `F`, or the 🔍 button. Every word counts, in any order, and a name finds what that person wrote. `Enter` and `Shift` + `Enter` step through what matches |

Only the person who starts playback hears the sound. One item plays at a time.

## Blind comparisons

Select 2–12 notes, headings, pictures, videos, sounds or links and choose **Compare**.
Give the comparison a title. Show all the options together or compare every pair,
with up to three passes. **Add to canvas** creates one widget. Drag its title to move
it, double-click to rename it, or select it and drag the bottom-right handle to resize it.
Choose **Expand** to use the window for a closer look. Press Escape or **Close** to return
to the same spot on the canvas with your selections and draft feedback intact.
You can run several comparisons independently. Edits to the originals leave the rounds unchanged.

By default, each round shuffles the options and hides labels, authors, captions and link titles.
You can turn either setting off. Blind mode hides clues in the presentation only.
The content and URLs may identify an option, and the originals remain on the board.

Pick one option, pick several for a tie, or choose **Reject all**. Add optional feedback,
then click **Vote**. Everyone with the board link can participate. Each browser profile
has one vote per round and can update it until the round ends. When everyone has voted,
any voter can choose **Next round** or **Reveal results**.

Before reveal, use **Back** and **Next** to review rounds one at a time without moving anyone else.
Choose **Update vote** to replace your vote or feedback, then **Current round** to jump
back to the live round. Only votes submitted in this browser profile can be changed.
Submitted votes and progress survive refreshes.
Settle the widget to put it away with its results.

Each round splits one point by vote share. Ties split that vote equally. A rejection
awards no points for that vote. Scores add up across appearances. Expand a round to
see the options, their identities, votes and comments. **Save summary note** optionally
adds the outcome to the canvas. [Agents can create comparisons and read results](agents.md#comparisons)
directly from the widget.

## Sections and locks

An item belongs to a section when its center is inside the frame. Drag the title to
move the whole section. When an item reaches the edge, the section grows and moves
other items or sections out of the way. If that item leaves, the edge shrinks back.
Previously empty space stays open, and other items stay where they were pushed.

Choose **Tidy** to arrange the contents in rows in reading order and close the gaps.
Deleting a section keeps its contents.

Locked items can't be edited or deleted until someone unlocks them. People can't drag them either, so
nothing knocks them out of place, but they travel with their section, and agents can still move them
to organize the board.

## Working together

While someone writes in or moves something, everyone else sees their name on it, and it can't be moved,
rewritten or deleted until they are done, by people or by agents. Nothing else is pushed into it to make room
either. Add your name at the top so people know who it is.

If two people change the same item at once, both changes are kept. If they rewrite the same words, the
other version is kept as a note beside it.

## History

Open **History → Agents' changes** to review the last 300 changes, newest first.
**Undo** reverses the parts that are still as the agent left them. If someone has
since edited, moved or commented on an item, hypercanvas tells you what it kept.
Choose **Redo** to reapply a change.

**Settle** moves a thread to **History → Settled** with its comments, answers and
connecting arrows. Choose **Bring back** to restore it where it was, including
likes and locks. [Agents can also preview and restore threads](agents.md#handoffs-and-threads).

![The Trailhead board in dark mode, with History open on the agent's changes, each with an Undo button.](history.png)

## Dictation

Dictation runs [Whisper Base](https://huggingface.co/Xenova/whisper-base) in the browser on
localhost or HTTPS. Audio stays in memory on your device. Only the text goes to the board.
While you speak, a temporary preview updates as the model processes each phrase. Pausing
inserts the phrase into the note. **Stop** finishes the last phrase. Leaving the editor keeps
the inserted text and cancels unfinished speech. Each session lasts up to two minutes.

Whisper automatically uses the board title, section names, nearby notes and recurring names
as spelling hints. If speech recognition splits a mixed-case name into two words,
the editor can rejoin them using the spelling on the board. If it gets a name wrong,
edit the text as usual. Short corrections get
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
