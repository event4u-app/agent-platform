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
`voice_start`, which only Rust writes; tray and pet receive the same lines as the
`voice://line` event, for display only, and read the last state with
`voice_state` when they open. A line another webview emits as that event never
reaches a draft. The tray may only mute; unmuting comes from the main window.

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
say so. `agent-nexus voice send` and the bridge inbox are open to any local
process, so neither ever produces `seen:true`: the CLI has no switch for it, and
the inbox ignores a `seen` field in a request. An automatic send is
`seen:false`.

## The CLI mute flag

`<ROOT>/voice/mute` (`agent-nexus voice mute on`; `off` removes it): present
means muted. The ear only reads it, once per heartbeat, and acts when the flag
changes: raised, it handles it as `{"cmd":"mute","on":true}`; removed, as
`{"cmd":"mute","on":false}`. An ear that starts under the flag starts muted.
While the flag exists it outranks stdin: `mute` `on:false`, `listen` and `arm`
answer `voice.state muted` and open nothing. A flag that did not change never
undoes a mute sent on stdin. Way out:
`voice mute off`, and the `store-manifest.json` row `voice-mute`.

## Who may call `voice send` and `voice start`

Voice comes from the person at the desktop. `voice send`, `voice start` (both
steps) and `voice mute off` are refused from inside an agent session, read from
the host's process table. Where that table cannot be read (Windows today), the
CLI cannot tell an agent from a person, so the three are refused there too;
`voice mute on` stays open to every caller.

## Confirming a `voice start`

The announcement's token (`vs1.<issued>.<nonce>.<mac>`) is recorded, as the
SHA-256 of the token and of what it was minted for, in
`<ROOT>/voice/start-tokens.json`. `--confirm` starts only a token found there,
unexpired (2 minutes), whose project, folder, agent, account and prompt still
resolve to what it was minted for; the confirm removes the entry before the
start runs. A token formed correctly but never announced on this machine starts
nothing. A replay after a start answers the first start from the headless start
store. Way out: entries expire and are pruned on every write, and the
`store-manifest.json` row `voice-start-tokens`.
