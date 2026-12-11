# Voice contract (Nexus Voice, "the ear")

Status: v1, in progress. Source:
`agents/roadmaps/road-to-a-voice-that-stops-when-you-do.md` (D1, D4, D7, D10,
D12; steps 1.1 to 1.4). The ear is its own process (`voice/`, binary
`nexus-voice`); the app and the CLI start it and read its lines. Audio never
leaves the ear: no line carries samples, and the ear writes no audio anywhere.

Code: `voice/` (the ear), `src/protocol/voice.ts` (the I/O-free types and the
line check, mirrored in `gui/src/voice/protocol.ts`), fixtures in
`tests/fixtures/voice/` (one per event; the GUI, the CLI and the ear's tests
read the same files).

## Starting the ear

```
nexus-voice --dir <ROOT>/voice --owner-kind app|cli
            [--from-file x.wav --transcript x.txt] [--speaker os|log]
            [--silence-ms N]
```

- `--dir` is the only directory the ear writes to: its lease
  (`owner.lock`, `owner.json`) and, later, its models (`models/`, step 1.7).
  `<ROOT>` is `$AGENT_SWITCH_HOME` or `~/.agent-switch`. A `--dir` that is a
  symlink is refused (`voice.error` `io`, exit 1) and nothing is written. No
  write in the ear follows a symlink: files are replaced by writing a new file
  beside them and renaming it over, so a link is replaced, never its target.
- `--from-file` reads a 16-bit PCM mono WAV instead of a microphone and emits
  the same events. `--transcript` is the file engine's recognizer: lines of
  `<ms> <word>`, a word heard at that offset. This build has no microphone
  engine; the engine is chosen by benchmark 0.5 (D2) behind the same port.
  The file is read only while an utterance is listening; `arm` opens it but
  consumes no audio. After its end the file hears silence in real time, as a
  microphone in a quiet room would, so silence and the hard stops still end an
  utterance (a gap while nobody listens is not delivered as backlog).
- `--speaker log` writes what it would say as events instead of calling the OS
  voice (tests).

## One owner (lease)

Ownership is an exclusive advisory lock (`File::try_lock`) on
`<dir>/owner.lock`, taken before the ear opens any audio source and held for
its whole life; the OS releases it when the process ends, however it ends. So a
live ear is never taken over, whatever its record says, and a dead one is
replaced at once. `owner.lock` is empty and stays in `--dir`: removing it would
let a waiter lock an unlinked file while a newcomer locks a new one.

The lock only excludes while `--dir` and `owner.lock` stay where they were. So
the ear records what both are when it takes the lease (on unix device and inode;
on Windows the creation time, the only identity stable Rust reads there, which a
file re-created under the same name within seconds can share, and where the OS
refuses to rename or delete a dir holding the ear's open lock anyway) and looks
again every second. When `--dir` was renamed, deleted or replaced, or
`owner.lock` was removed or swapped, the ear stops: it closes its source, emits
one `voice.error` `io` naming what changed and then `voice.state` `off`, exits 1,
and writes nothing more into either path, not even the removal of its record.
That also covers an uninstall that removes `<ROOT>` while the ear runs. The look
and the write that follows it are two steps: a swap landing between them inside
one beat is not caught before that one write.

`<dir>/owner.json` (`{"pid","kind","since","beat"}`: numbers, `kind` is `app`
or `cli`) is the readable record of the owner, written right after the lock is
taken and every second after (`beat`); the ear writes it again if anyone else
replaced it. It decides nothing for the ear. Readers (the app, the CLI) count a
record whose `beat` is older than 5 s as a dead ear. A second ear exits with
code 3 after one `voice.error` line with `code:"owner_busy"` and the owner as
the record names it (`kind` `unknown` when the record is unreadable or foreign);
it opens no source and writes nothing. The record is removed on `quit` or when
stdin closes. Way out: `store-manifest.json` rows for `voice/` and
`voice/owner.lock`.

## Lines out (stdout, one JSON object per line, `v:1`)

| `t` | Fields | Meaning |
|---|---|---|
| `voice.state` | `state`: `off`\|`muted`\|`armed`\|`listening`\|`pause`\|`writing`\|`speaking` | the ear's state (D12; "sending in …" is the app's countdown, not an ear state) |
| `voice.level` | `level`: 0..1 | input level for the meter, at most 10 per second; a number, never samples |
| `voice.partial` | `utt` (non-empty string; the ear emits `u<n>`), `text` | words so far of utterance `utt`; never sent anywhere |
| `voice.final` | `utt`, `text`, `lang`, `engine`, `start` (epoch ms), `reason`: `silence`\|`stop`\|`hard_stop` | the utterance's text; `text` is `""` when nothing but noise or known ghost phrases was heard |
| `voice.wake` | `phrase` | reserved for Phase 5; not emitted |
| `voice.said` | `id` | the OS voice finished sentence id `id` (or was stopped) |
| `voice.error` | `code`, `message`, `owner?` | `owner_busy`, `no_device`, `no_model`, `bad_command`, `io`; `owner` is `{pid,kind,since,beat}` |

When the ear exits, the app emits one synthetic `voice.state` line with
`state:"off"` so a window never keeps showing a dead ear as live, unless a newer
ear already took its place.

In the app, Rust checks each line's exact fields and types again before passing
it on. The main window hears the ear only over a channel it hands to
`voice_start`, which only Rust writes, and never subscribes to `voice://line`.
Tray and pet receive only the `voice.state` lines as the `voice://line` event,
for display only, and read the last state with `voice_state` when they open.
Partials, finals, `voice.said`, `voice.level` and errors are never sent as that
event: `emit_to` a label also reaches every listener registered without a
target in any webview, so the event carries no words. Any webview may emit that
event name; a forged one can only change what the tray or the pet shows, never
insert text, send, or drive the ear (the bridge and both views drop everything
but a state). The tray may only mute; unmuting comes from the main window.

The app runs only the ear that sits beside its own executable
(`nexus-voice`, `nexus-voice.exe` on Windows), never one from `PATH` or from a
user-writable directory such as `<ROOT>/bin`. That path must be a regular,
executable file itself: a symlink is refused, so the app never runs whatever a
link names. No ear there: the mic stays off with `voice_unavailable`.

Every line is checked by `parseVoiceEvent`: an unknown `t`, an unknown field or a
string longer than 4096 characters is refused, so a line cannot smuggle audio.
The ear also keeps every line within 8 KiB of UTF-8 (newline not counted): a
text field is cut at a character boundary until it fits, counted as escaped in
the line.

## Lines in (stdin)

`{"cmd":"arm"}` · `{"cmd":"listen","lang":"de"|"en"}` (`lang` is required) · `{"cmd":"stop"}` (end
the utterance now; a final follows) · `{"cmd":"cancel"}` (drop it; no final) ·
`{"cmd":"mute","on":true|false}` (muted closes the source) ·
`{"cmd":"say","id":"…","text":"…"}` (refused with `bad_command` when its id
cannot fit a `voice.said` line, or when its sentences would pass 32 waiting
sentences in all; a refused `say` is never spoken and gets no `voice.said`) ·
`{"cmd":"hush"}` (stop speaking only) ·
`{"cmd":"vocab","names":["…"]}` (at most 256 names of at most 128 characters
each) · `{"cmd":"quit"}`. While muted, `listen` and `arm` answer
`voice.state muted` and open nothing. A line longer than 64 KiB, or anything
else not listed, answers `voice.error` `bad_command` and changes nothing. At
most 64 command lines wait to be handled; lines arriving while 64 wait are
dropped, and one `voice.error` `bad_command` per turn of the ear names how many.

The OS voice is `/usr/bin/say` by absolute path, never one found on `PATH`.

## End of listening

An utterance ends on silence after speech (`--silence-ms`, default 1200 until
benchmark 0.7 sets it), on `stop`, or on a hard stop: 60 s without a word, or
10 min in all. End of listening is never "send" (D4): what happens with the
text is the app's decision.

## What a voice turn carries

A turn the owner spoke carries `input:{mode:"voice",seen}`, and only those two
fields: `start` and `engine` (D7) are not carried until the session-line
contract takes them. `seen` is true only when the owner sent the text by key or
button after it was on screen, and only the chat window's own bridge input can
say so. On screen means at least 800 ms since the latest final went into the
draft: a key or button send sooner than that is `seen:false`, and the words the
person types around it do not reset that clock or change the label. A press
queued while the ear is starting is dropped by Esc or a chat switch, never
replayed afterwards. `agent-nexus voice send` and the bridge inbox are open to any local
process, so neither ever produces `seen:true`: the CLI has no switch for it, and
the inbox ignores a `seen` field in a request. An automatic send is
`seen:false`.

## The CLI mute flag

`<ROOT>/voice/mute` (`agent-nexus voice mute on`; `off` removes it): present
means muted. Anything at that path counts as present, whatever it is (a FIFO, a
symlink, a directory, a file that is not UTF-8): the ear looks at the entry
without opening or following it, once per heartbeat, and fails closed. The flag
can only add a mute: raised, the ear handles it as `{"cmd":"mute","on":true}`;
removed, the ear stays muted, because any process of the user can delete the
file and must not reopen the microphone by doing so. The ear unmutes only on a
stdin `{"cmd":"mute","on":false}` (which only the app's main window sends) that
arrives while no flag exists; the ear looks at the flag again when that command
arrives rather than trusting the last beat. An ear that starts under the flag
starts muted. While the flag exists it outranks stdin: `mute` `on:false`,
`listen` and `arm` answer `voice.state muted` and open nothing. A flag that did
not change never undoes a mute sent on stdin. Way out: `voice mute off` removes
the flag, then the main window's unmute reopens the ear; and the
`store-manifest.json` row `voice-mute`.

## Who may call `voice send` and `voice start`

The CLI confers no owner authority. Every turn `voice send` and `voice start`
can produce is `input:{mode:"voice",seen:false}`, which `countsAsOwner` counts as
not typed by the owner for class C and R, exactly as plain `send` (`remote`) and
`run -p` (`remote`) already do for any local process. A hosted session gets no
turn from the CLI at all (see below).

`voice send` and `voice start` (both steps) are refused when the host's process
table shows the call runs inside an agent session (D14: agent output is never a
caller). That check is a refusal of agent output, not evidence that a person is
present: a same-user process with no agent ancestor and no agent marker passes
it. It stays fail-closed: where the table cannot be read (Windows today), both
are refused, and stay so until voice exists on Windows (deferred in the roadmap).
The caller is checked before `-` reads stdin, and stdin is refused above 64 KiB.

An owner-held proof for starting from the CLI (a token only the desktop's Rust
side records, checked by `voice start --confirm`) is not built. The GUI's own
path is the owner path.

`voice mute on` and `voice mute off` are open to every caller on every
platform: `off` only removes the flag, which by itself unmutes nothing (see The
CLI mute flag), so it needs no caller check and claims no person.

## `voice send` into a hosted session

A hosted session's terminal takes keystrokes, which carry no label. So `voice
send` puts the text into its input line through the input lease, as one
bracketed paste (the clips path), and never presses Enter: the owner submits it
in the terminal, and the turn the agent then sees is the owner's own keystroke.
An open menu (a permission or a question) or a draft in the input line refuses
it with `continue`'s sentences, so spoken words never pick a menu option. The
screen is read inside the paste, after the wait for a quiet terminal, after
the text is loaded into its buffer and after the check for a key pressed there
meanwhile, so the next tmux call is the paste: a menu or a draft that appears
while the text is on its way, or such a key, refuses it too, and the buffer is
deleted. The paste itself is one server-side command that searches the screen
for a menu once more (clips.md C7), so a menu drawn after the read is refused as
well. What no check sees is a menu the agent opens after the paste arrived but
before it read it; so text that is nothing but a menu choice (a number of up to
three digits, one letter, yes, no, ja, nein, with spaces and punctuation around
it, judged on the text as it would be pasted, control characters removed) is
refused before anything is sent, and a sentence such as "ja, mach weiter"
goes in. The
result is `{via:"host", status:"delivered", input:null}` with a reason saying it
waits for the owner's Enter. Plain `send` is unchanged: it types the text and
presses Enter. A spoken message to a chat is written only when `bridge/`,
`bridge/inbox/` and the chat's folder under `<ROOT>` are real folders; a symlink
there refuses it and nothing is written.

## Speech models

`<ROOT>/voice/models/<id>`: an id is `[a-z0-9][a-z0-9._-]{0,63}` that neither
ends in `.` nor holds `..` (Windows drops a trailing dot, so `tiny.` would alias
`tiny`). A download writes its own partial (every byte, however many writes the
file system takes), then checks the folder and the partial again (same device
and inode as when it began, still under the real root) and only then renames
the partial into place; a folder swapped during the download publishes nothing
and removes nothing it did not create. Way out: `voice models rm <id>|--all`.

## Confirming a `voice start`

The announcement's token (`vs1.<issued>.<nonce>.<mac>`) is recorded, as the
SHA-256 of the token and of what it was minted for, in
`<ROOT>/voice/start-tokens.json`. `--confirm` starts only a token found there,
unexpired (2 minutes, read again under the store's lock at the moment of the
consume), whose project, folder, agent, account and prompt still resolve to what
it was minted for; the confirm removes the entry before the start runs. A token formed correctly but never announced on this machine starts
nothing. A replay after a start answers the first start from the headless start
store. Way out: entries expire and are pruned on every write, and the
`store-manifest.json` row `voice-start-tokens`.

## Conversation mode in the window

The window's conversation controller (`gui/src/voice/conversation-store.ts`)
drives the pure reducer `src/voice/conversation.ts` with the open chat's session
lines and the ear's lines, and carries out what it asks for.

- **One ear, two owners.** The composer's dictation and the conversation share
  the app's one ear through `gui/src/voice/hub.ts`. Words go to the owner whose
  `listen` started the current utterance. While one owner's utterance is pending
  or running, the other owner's `listen` is refused (`voice_in_use`) and its
  `stop`/`cancel` are not sent. When the last subscriber leaves, the hub stops
  the ear, so the microphone closes.
- **Explicit, per chat.** The mode is a switch beside the mic; outside it
  nothing is said and no mic opens. It turns on only once the quiet-hours window
  is known; a failed query turns it on silent with a note. Leaving the chat,
  closing it, the bridge restarting, the document becoming hidden
  (`visibilitychange`, `pagehide`), or a gap between two ticks longer than
  `SLEEP_GAP_MS` (30 s: the computer slept or the window was frozen) ends it; a closed or restarted chat is
  forgotten (`session.gone`), so a question from a dead bridge is never read out
  again. By default the mic opens only on Talk, or once for a heard
  confirmation (see Confirmations); the self-opening window of D8 after a
  question is the `selfOpen` voice setting (see below).
- **Only live lines.** Only events a ready bridge appends count (`live`);
  history pages and a reopened chat's replay are never read out.
- **Questions.** A `question.requested` is read out once with its numbered
  options; a spoken number, ordinal or wording answers it through the open
  chat's bridge, bound to its id. A negated answer selects nothing. A question
  in an assistant's prose is read out but never answered: the chosen option goes
  into the composer as text. Approvals are answered by voice only as the
  `approvals` voice setting allows (see below; off by default).
- **Confirmations.** A start announcement or an interrupt confirmation is
  confirmable only after its speech finished: a `voice.said` for its last
  sentence, with no OS-voice error before it, and not cut by a `hush`. A "yes"
  before that, or one with a negation or cancel word ("don't" with any
  apostrophe, any "-n't", a "don t" the recogniser split), confirms nothing. A
  "yes" counts only in a recording opened for that confirmation: its own (once
  heard, it opens the mic once, without a tone, whatever `selfOpen` says), or
  Talk when the confirmation is what was asked last. A recording opened for a
  question (by Talk, or by itself after it) answers the question and confirms
  nothing. An
  interrupt confirmation ends with the turn it named; a start result is paired
  with its request by `rid`. While a start waits for "yes", the window shows its
  agent, project, folder and account.
- **Dictation.** Spoken text in the mode goes into the composer at the caret and
  is never sent; sent later from the composer, it carries `input.mode:"voice"`.
- **Speaking.** Every spoken text passes `src/voice/speech-filter.ts` on a
  speaker: quiet hours, no code, no secret hit, no path (a Windows or spaced
  path takes the rest of its sentence).

## Sending to another session by voice (2.6, window half)

Only in conversation mode, only in the window, and only with the `sendOthers`
voice setting on (off by default):

- **The phrase needs a verb and a colon.** "sag/schreib/schick ‹Sitzung›:
  ‹Text›"; "tell/message/send to/write to ‹session›: ‹text›". Without the colon
  the sentence is dictation, as before; a bare "an ‹X›:" or "to ‹X›:" is
  dictation too, so "to do: buy milk" stays text. A negated sentence is dictation; an allow, an approval or
  a mode, model or account change inside the text stays text and never answers
  or changes anything ("tell Backend: switch to Opus" sends "switch to Opus");
  only the session's name is checked against the refusals, and the same phrase
  alone is still refused.
- **Setting off:** nothing is sent; the window says sending to other sessions is
  off and that Settings › Voice turns it on.
- **The target** is found among the sessions the window lists
  (`src/voice/target.ts`): two similar names lead to a question, no match to a
  note, never all. On a speaker the question says only how many match; the
  names are on the screen (D11, AC9); headphones may read them. The open chat
  itself gets the text in its composer, never sent (D4).
- **Named before sending.** A speaker hears only the target's name and the word
  count (D11); the window shows target and text. Unlike a status answer, the
  single target's name is spoken, here and in the receipt: the person must hear
  whom it goes to before saying yes (4.2). A name the speech filter would drop
  or change (a path, a secret-shaped run) cannot be heard, so it is never armed;
  the note says to send from the session itself. "Yes" counts only after that
  announcement was heard to its end, within the confirmation window, only for
  its own request (`rid`) and only as Confirmations above say; lock, sleep, the
  mode ending, the target going away or `sendOthers` turned off drop it with a
  note. In quiet hours nothing can be announced, and a yes heard in them
  confirms nothing.
- **The send** is `agent-nexus voice send <key> <text> --json` (allowlist
  `voice-send`), run only after the voice settings, read again after the yes,
  still say `sendOthers` is on (off, or a failed read, sends nothing and says
  so). Each confirmed send keeps its own receipt until its answer (by `rid`): a chat gets a turn labelled `{mode:"voice",seen:false}`, a
  hosted session gets the text in its input line without Enter, a draft or open
  menu refuses with `continue`'s sentence. What is spoken afterwards comes from
  the CLI's answer only: sent, put into the input line (press Enter there),
  queued, or could not send with the reason on the screen. An older CLI without
  `voice send` is a "could not send".
- **Not covered:** a hosted terminal's keystrokes carry no origin label; that
  half of 2.6 waits for a label channel into hosted sessions.

## Voice settings

`<ROOT>/voice/settings.json`: `{"v":1,"approvals":"off"|"key-held"|"allowed","hint":bool,"selfOpen":bool,"sendOthers":bool}`
(owner 2026-12-09: "everything configurable, default off"). Code:
`src/voice/settings.ts`; CLI `agent-nexus voice settings [set <key> <value>|reset] [--json]`;
the window's Settings › Voice (`gui/src/v3/settings-voice.tsx`) reads and writes
through that CLI and hands every change to the conversation controller at once.

- **Every setting is off** on a fresh install, with no file, a corrupt file, a
  `v` other than 1, or any value that is not exactly a known one (`"true"`,
  `1`, `"always"` read as off), one setting at a time. A file or a `voice/`
  folder that is a symlink reads as all off. Reading never writes.
- **Writes** change one key: under the cross-process lock `voice/settings.json.lock`
  (the `remote.json` lock: created exclusively, holds the writer's pid, removed in
  `finally`, a dead holder's lock is cleared) the file is read again and replaced
  by a temp file and a rename inside a `voice/` folder that is not a symlink (a
  planted link is replaced, never written through); a busy file on Windows is
  retried as `remote.json` is. `reset` removes the file under the same lock. So
  two writers of different keys both stand, and a set that read the file before
  a concurrent off cannot write the old value back. Settings › Voice sends one
  write at a time.
- **Raising** a setting (setting it to anything other than `off`) is refused
  when the call runs inside an agent session, and where the process table cannot
  be read (Windows today), with `callerRefusal`'s reason (D14: agent output is
  never a caller). Lowering one and `reset` are open to every caller: they only
  take something away.
- **Way out:** `voice settings reset` (Settings › Voice: "Turn everything off")
  removes the file; the `store-manifest.json` row `voice-settings`.

The window's controller reads the settings when a conversation mode turns on,
after every `approval.requested` it is fed and when Talk is pressed; until an
answer arrives the last known values stand, and a read that fails sets
everything off. So a change made elsewhere counts from the next approval on.

## Approvals by voice (3.7, OQ-V3)

Only in conversation mode, only in the window, only through the open chat's own
bridge (`approve(id, always:false)`), and only allow once:

- The grammar names a narrow allow-once intent (`{kind:"approve"}`: "erlauben",
  "erlaube das", "einmal erlauben", "genehmige es", "allow", "allow it once",
  "approve", with ja/yes/ok/bitte/please before it). "Immer", "dauerhaft",
  "alles", "always", "permanently", "everything", "all", any extra word, and every
  mode, model or account phrase stay `refused` in every setting. A negated
  sentence is dictation.
- The reducer applies it only to the approval the listening window was opened
  for: the newest open approval of the session at the moment Talk opened it (a
  window opened by itself after a question is bound to none). An approval that
  arrives during the window does not move it. It applies only when: that approval
  is still open (resolved meanwhile: nothing is allowed, `approval.settled`); the
  setting is `key-held` or `allowed`; that approval's announcement was
  heard to its last sentence (its `voice.said`, no OS-voice error before it, not
  cut by a hush); with `key-held`, Talk is held down at the moment the final text
  arrives (pressing Talk opens the mic and holds; letting go before the final
  counts as not held); and the chat is the open one. The effect carries the
  approval id it was read out for; with no window approval, a late "allow" finds
  nothing (`approval.none`).
- **Confirmed only when applied.** "Allowed once" is said and noted
  (`approval.allowed`) only when the bridge resolves that approval with
  `decision:"allow"`. Until then it stays open for voice and a second "allow"
  sends nothing (`approval.applying`). A command that did not reach the bridge, a
  resolution other than allow, or no resolution within the confirmation time
  (15 s) is said and noted as `approval.not_applied`; an approval still open
  stays open.
- Every refusal changes nothing, is noted in the window and is said
  (`approval.off`, `approval.not_held`, `approval.not_heard`, `approval.none`,
  `approval.settled`, `approval.applying`, `voice.not_open`). Deny, "nein", "ja" alone and every other approval word stay
  `approval.screen_only`, as before.
- The announcement says how to allow it once only when the setting allows it
  ("hold Talk and say allow" / "press Talk and say allow"); with `off` it stays
  "only on the screen or with a key". An approval never opens the mic by itself.
- `agent-nexus voice send` and the bridge inbox have no answer path in any
  setting: "erlauben" sent there is a message (`tests/voice-send.test.ts`).

## The voice hint (3.10, OQ-V5)

With `hint` on, a Claude session started by `voice start` gets one fixed
sentence, "The person speaks and listens: ask short questions and offer
numbered options.", as `--append-system-prompt` on its first `run -p` (a new
session only). The prompt reaches the agent byte for byte on stdin. `voice
start` asks for it with `AGENT_NEXUS_VOICE_HINT=1` beside the turn label
`voice`; `run -p` takes both out of its environment and honours the flag only
when the label is `voice`. The flag carries no text, so whoever sets it can only
add this sentence. The start's result says so (`hint`, both on the announcement
and on the start) and `voice start` prints it. Codex gets none and the result
says why (`hintSkipped`): its only instruction override,
`-c developer_instructions=…`, replaces the account's own instructions instead
of adding to them. A start over the SSH door (label `remote`), an MCP start and
a plain `run -p` never get it. Off: argv, prompt and environment are as before.

## The self-opening mic (OQ-V6)

With `selfOpen` on, a question read out in conversation mode opens the mic by
itself 1 s after its last sentence was heard, for at most 8 s (D8), after a
short tone: the app plays the fixed system sound `Tink.aiff` through
`voice_tone`, a Tauri command that takes no value (the webview has no audio API,
`csp.test.ts`). `voice_tone` returns only once `afplay` played the sound to its
end, and fails when no tone played: no sound file, a player that did not start
or exited with a failure, and every platform but macOS, which has no tone yet.
The mic opens only after a tone that played (`tone.done` with its `rid`); when
none played it stays closed and one note says so (`selfopen.no_tone`), the
question having been read out. The setting is checked again when the mic would
open, and turning `selfOpen` off cancels a self-open still to come and cancels a
self-opened recording (no final, so it neither answers nor ends the mode); a
recording opened by Talk stays. Nothing is written anywhere. The first self-opened window that closes
unanswered ends the mode for that session (`mode.unanswered`, one note):
"unanswered" is an empty final, a final that is only the announcement's own
echo, or no final at all within the grace after its `stop`. A window opened by
Talk never ends the mode. With `selfOpen` on there is no 10-minute idle end; off,
today's idle end stays and the mic opens only on Talk. Lock and sleep end the
mode as far as the window can tell: there is no OS lock or sleep signal yet
(step 1.5), so the end comes from the document turning hidden, the page going
away, or a gap between two ticks longer than `SLEEP_GAP_MS` (30 s), which ends
every mode and drops a scheduled self-open before anything else on that tick. A
screen lock without sleep that leaves the document visible is still not seen.

## Threat model (3.7, 3.10, OQ-V6)

Each line has a negative test.

| Threat | Answer | Test |
|---|---|---|
| (a) Bystander speech approves | `off` (default): no sentence approves anything, held key or not; `key-held`: "erlauben" without the held key changes nothing and says why | `voice-conversation-approvals.test.ts` "threat (a)", "key-held verify" |
| (b) Replayed audio, its own announcement played back | the announcement heard back is dropped as self-echo; nothing approves before the announcement was heard; the effect is bound to the approval id; a settled, stale or forgotten id is refused; a mode turned off and on forgets what was heard | `voice-conversation-approvals.test.ts` "threat (b)" (both) |
| A delayed "allow" lands on another approval | the window is bound to the approval newest when Talk opened it; resolved meanwhile, nothing is allowed | `voice-conversation-approvals.test.ts` "a delayed allow approves only …", "the window's approval stays …" |
| "Allowed once" heard for an approval that was not applied | said only on the bridge's `approval.resolved` with `allow`; a refused command, another resolution or none in time is said as not applied and stays open | `voice-conversation-approvals.test.ts` "'Allowed once' is said only after …", `conversation-store.test.ts` "a command the bridge did not take …" |
| The mic opens by itself with no tone, after selfOpen was turned off, or after a sleep | the mic opens only after `voice_tone` played to its end; off cancels a scheduled self-open and a self-opened recording; a tick gap over 30 s ends the mode first | `voice-conversation-selfopen.test.ts` "the mic opens only after the tone …", "turning selfOpen off …"; `conversation-store.test.ts` "a gap in the ticks …"; `voice.rs` `the_tone_is_ok_only_when_it_played_to_its_end` |
| Two writers of the settings undo each other (an off restored) | one key per write under the file lock, read again inside it | `voice-settings.test.ts` "set changes one key under a lock …", "two processes …"; `settings-voice.test.tsx` "saves go one at a time" |
| (c) Agent output as caller | `voice send "erlauben"` and a voice inbox line are messages in every setting; raising a setting from inside an agent session is refused | `voice-send.test.ts` "threat (c)", `voice-settings.test.ts` "raising a setting refuses an agent caller" |
| (d) "Always allow", mode, model, account | refused in every setting, before the allow-once intent is considered | `voice-grammar.test.ts` "threat (d)", `voice-conversation-approvals.test.ts` "threat (d)" |
| (e) Defaults | fresh install, missing file, corrupt file, unknown value: off, per setting; a window that cannot read the settings: off | `voice-settings.test.ts` "defaults: …", `conversation-store.test.ts` "threat (e)", `voice-conversation-approvals.test.ts` "defaults", `voice-conversation-selfopen.test.ts` "OQ-V6 default", `voice-start.test.ts` "3.10 default" |
| A bystander in `allowed` | by design: anyone who can speak into the open mic after the announcement can allow that one approval once; Settings › Voice says so, which is why `off` is the default | — |
| The hint as an injection channel | the flag carries no text; only a voice-labelled `run -p` honours it; the prompt is untouched | `voice-start.test.ts` "3.10: run -p adds the hint only …" |
