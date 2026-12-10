# Packs — looks that install without a release

The contract between a pack (a folder of data a person adds) and Agent Nexus,
which checks it, stores it and shows it. Roadmap:
`agents/roadmaps/road-to-packs-that-carry-only-looks.md` (step 0.1). Status:
**contract only**. No installer, loader or command exists yet; Phase 1 starts on
its trigger (see "Schedule" below). Every rule here is what Phase 1 builds and
tests against, so a change to a rule is a change to this file first.

## What a pack is

A pack is **data**: figures (pet sprite sheets) and themes (colour palettes). It
changes how Nexus looks, never what a state means. Nothing in a pack runs: no
script, no markup, no stylesheet, no font, no binary.

| Product | Owns |
|---|---|
| Agent Nexus | looks: figures, themes, later skins and other renderings |
| Agent Config | behaviour: skills, rules, commands, settings |

A manifest that contributes anything other than looks is refused. Config, skill
and rule packs are Agent Config's and never install through Nexus.

`kind` has two values. `pack` is data and is the only kind Phase 1 loads.
`plugin` is code (a renderer, 3D included); it is refused with `kind-plugin`
until a frame around it is proven closed on macOS, Linux and Windows (roadmap
Phase 3) and a consent step ships in the same change as its loader (Phase 4).
Whether "3D or other renderings" may also arrive as data (a built-in renderer
with model assets) is an open owner question; schema 1 reserves `renderer` for it.

## Manifest — `pack.json`

One regular file at the root of the pack folder. JSON, UTF-8, at most 64 KB.
**Unknown keys are refused** at every level (`schema`), so a typo never passes
silently and a later schema can add keys without an old Nexus guessing at them.

```json
{
  "schema": 1,
  "id": "night-shift",
  "version": "1.0.0",
  "kind": "pack",
  "name": "Night shift",
  "licence": "CC-BY-4.0",
  "contributes": {
    "figures": [
      { "id": "night-owl", "name": "Night owl", "sheet": "figures/night-owl.webp", "frame": { "w": 48, "h": 52 } }
    ],
    "themes": [
      {
        "id": "night-shift-dark", "name": "Night shift", "mode": "dark",
        "ui": {
          "bg": "#101418", "panel": "#151a20", "rail": "#12171c", "line": "#2a323c", "text": "#d8dee9",
          "brand": "#e0a050", "info": "#6cb6ff", "ok": "#7ec699", "warn": "#e5c07b", "alert": "#f07178",
          "violet": "#c792ea", "orange": "#f78c6c", "teal": "#4fd6be", "pink": "#ff79c6"
        },
        "terminal": {
          "bg": "#101418", "fg": "#d8dee9",
          "ansi": ["#1b2027", "#f07178", "#7ec699", "#e5c07b", "#6cb6ff", "#c792ea", "#4fd6be", "#c8ccd4",
                   "#5c6370", "#ff8b92", "#a3e8b8", "#f5d48f", "#8fcbff", "#dcaaf5", "#7ee8d6", "#ffffff"]
        },
        "diff": { "add": "#3a5a40", "del": "#6a3a3a" }
      }
    ]
  }
}
```

| Key | Rule |
|---|---|
| `schema` | required, `1`. Another value is refused `schema`. |
| `id` | required, `^[a-z0-9][a-z0-9-]{1,39}$`; equals the folder name. |
| `version` | required, `MAJOR.MINOR.PATCH`, digits only. |
| `kind` | required, `pack` (loaded) or `plugin` (refused, see above). |
| `name` | required, 1–60 characters, shown as data (escaped), always beside the `id`. |
| `licence` | required, an SPDX identifier; shown in the pack list. |
| `contributes` | required, only `figures` and `themes` (each optional, ≥ 1 entry in total); another key is refused `contributes`. |
| `renderer` | reserved; refused on schema 1. |

**Figure entry:** `id`, `name`, `sheet` (a path under `figures/`), `frame.w` and
`frame.h` (integers 16–256), all required.

**Theme entry:** `id`, `name`, `mode` (`dark` | `light`), `ui`, `terminal`, `diff`,
all required. `ui` carries the roles of `Palette` in
`gui/src/v3/themes/registry.ts`; the required ones are `bg panel rail line text
brand info ok warn alert violet orange teal pink`, the optional ones `raise line2
soft muted faint onBrand`. `terminal` needs `bg`, `fg` and exactly 16 `ansi`
colours, may carry `cursor` and `selection`. `diff` needs `add` and `del`.

**Ids.** A figure or theme `id` follows the pack-id pattern. Within one manifest
every id is unique. An installed pack's ids must not equal a built-in id or an
id of another installed pack (`id-collision`). Built-ins are the one exception
to themselves: the bundled pack that defines `darcula` is where that id comes
from, not a collision with it.

There is no `hash` or `source` key a pack author writes about the pack. Both
are what Nexus records in `packs.lock` on install (below), and the hash is what a
listed source pins (Phase 2).

### Figures

A figure is one sprite sheet in the reaction grid of `gui/public/pets/README.md`:
8 columns × 9 rows, one reaction per row, the frame counts and row order of
`gui/src/pet/model.ts` `ROWS`. The sheet is exactly `8 × frame.w` by
`9 × frame.h` pixels. A pack never changes which reaction a state plays — that
map is Nexus's — and never its timing: a sheet is a **still** image (an animated
WebP, a WebP with an `ANIM` chunk, or an APNG with an `acTL` chunk is refused
`file-type`), so motion stays under Nexus's reaction timing and its motion setting.

The sheet is the **in-app sheet at drawn size**: decoded (width × height × 4
bytes) it is at most **786,432 B (0.75 MB)**. The 192×208 export for outside pet
players (`gui/public/pets/README.md`) may ride along under `export/`; it passes
the same file checks (static WebP, sheet dimensions at 192×208 frames) and Nexus
never decodes it for display.

### Themes

A theme carries colours only. Every value is `#rrggbb` — six hex digits, no
alpha, because the contrast math works on opaque colours and a transparent
foreground would pass it while vanishing on screen. Anything else — an alpha
value, a CSS keyword, `var()`, `url()`, a gradient — is refused `markup`.

A pack theme has no `exact` tokens: it always runs through the derivation the
built-ins use (`gui/src/v3/themes/resolve.ts` `resolveTheme`). Only a bundled
pack may carry `exact` (the shipped Agent Nexus palettes need it).

The **contrast check runs on what Nexus produces**, the resolved `--ac-*` and
terminal values, with the floors of `packages/theme` (`TEXT_FLOOR` 4.5:1,
`UI_FLOOR` 3:1) and the colour math of `gui/src/v3/themes/color.ts`. The
`contrastChecks` of `packages/theme` reads a different token vocabulary and is
not called on a pack. Every pair below is gated; a failure refuses the pack
`contrast`:

- `text`, `soft`, `muted` on `bg`, `panel`, `rail`, `raise` (text);
- `ok`, `warn`, `alert`, `info` text tokens on `bg` and `panel` (text);
- `brand` and `line2` on `bg` and `panel` (non-text); `onBrand` on `brand` (text);
- terminal `fg` and the 16 `ansi` colours as the terminal shows them on terminal `bg` (text);
- `diff.add` and `diff.del` as backgrounds under `text` (text).

## What a pack may never change

- **Status words and verdicts.** The words for a state (running, waiting,
  failed, approved, denied) and a verdict come from Nexus's language files,
  never from a pack. A pack carries no UI text other than its own names.
- **What a colour means.** A theme may pick the hue for ok, warn and alert; the
  meaning of each role is fixed, and the state is always also shown as a word
  or icon, never by colour alone.
- **Approvals and trusted controls.** The approval card, the allow and deny
  controls, the owner's seat and permission prompts read a **fixed trusted token
  set**, not the theme tokens set on `<html>` (today the approval card in
  `gui/src/v3/chat.tsx` uses the theme tokens; Phase 1 moves it). A selected pack
  theme leaves their colours, borders and text byte-identical.
- **What a figure reacts to**, and when (still sheets only, see Figures).
- **The window's rules.** The main window's CSP is unchanged by packs
  (`frame-src 'none'`, `worker-src 'none'`, `script-src 'self'`,
  `img-src 'self' data:`). Pack images reach a window as `data:` URLs read by
  the CLI, never as a file URL or through a new asset scope.

## Files a pack may contain

An allow-list, checked on every entry before anything is stored:

| File | Allowed |
|---|---|
| `pack.json` | exactly one, at the root |
| `figures/*.webp`, `figures/*.png` | still sprite sheets; magic bytes match the extension |
| `export/*.webp` | the optional 192×208 still export |
| `LICENCE`, `LICENCE.txt`, `README.md` | UTF-8 text, shown as plain text only, never rendered |

Every entry is a **regular file** or one of the folders above; a named pipe, a
socket or a device is refused `file-type` before it is opened for reading.
Everything outside the list is refused `file-type` — SVG, HTML, CSS, JS, fonts,
archives and any other extension included. The `markup` refusal concerns colour
values in the manifest; `README.md` may contain anything because nothing
interprets it.

| Limit | Value |
|---|---|
| sheet, decoded | ≤ 786,432 B |
| sheet, on disk | ≤ 1 MB |
| text file | ≤ 64 KB |
| files | ≤ 64 |
| pack on disk | ≤ 8 MB |
| folder depth | ≤ 2 |
| figures / themes per pack | ≤ 32 each |
| installed packs | ≤ 32 |
| path segment | `[A-Za-z0-9._-]`, 1–64 characters |

A path segment must also pass the name rules of `src/files/paths.ts`
(`checkName`): not `.` or `..`, no trailing dot or space, no Windows device name
(`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, with or without an
extension), no 8.3 short form. Two paths that differ only in letter case are
refused `case-collision` (macOS and Windows file systems fold case); two entries
with the same path are refused `duplicate`.

## Refusals

A refused pack writes nothing: the packs folder and `packs.lock` stay
byte-identical. Every refusal has a stable code (in `--json`). The GUI shows its
reason in every language the app ships; CLI output stays English (AGENTS.md).

| Code | When |
|---|---|
| `path-escape` | a path resolves outside the pack folder (`..`, an absolute path, a drive letter, a UNC path) |
| `link` | a symbolic link, a junction or a hard link (link count > 1) anywhere in the pack |
| `oversize` | any limit in the table above, including bytes actually produced while reading |
| `file-type` | an entry outside the allow-list, not a regular file, an animated image, or magic bytes that do not match the extension |
| `markup` | a colour value that is not `#rrggbb` |
| `contrast` | a theme that fails a pair above after derivation |
| `id-collision` | a pack, figure or theme id already built in, installed, or used twice in the manifest |
| `case-collision` | two paths equal under case folding |
| `duplicate` | two entries with the same path |
| `bad-name` | a path segment that fails `checkName` |
| `schema` | a manifest that does not parse, has an unknown key, or breaks a rule in "Manifest" |
| `contributes` | a contribution other than figures and themes |
| `kind-plugin` | `kind: plugin` before Phase 4 |

The loader adds two states for an installed pack: `hash-mismatch` (the files no
longer match `packs.lock`) and `unlocked` (a folder with no lock entry).

## Reading and writing — the bytes checked are the bytes used

A check on one read and a use on another read is no check: anything the person
runs can swap a file in between. So:

- **Install** never copies from the source after checking it. It reads each
  entry once, through a handle opened without following links (`O_NOFOLLOW`
  where the OS has it, then `fstat` on the handle: a regular file of the size
  seen), into a staging folder `<root>/packs/.staging-<random>/` created with
  `O_EXCL` semantics. Every check (size, magic bytes, decode, contrast) runs on
  the staged bytes, and the hash is taken over them.
- **Reading stops at the limit.** Sizes declared by a zip's directory or by
  `stat` are a first filter only; the reader counts the bytes it actually
  produces per entry and in total and aborts with `oversize` the moment a
  limit is passed (decompression bomb, a file growing while read).
- **Commit** is one rename: under the packs lock file (one writer at a time,
  the same file-lock helper the other Nexus stores use), the staged folder is
  renamed to `<root>/packs/<id>/` and `packs.lock` is rewritten through a
  temp file and rename. A failure before the rename leaves only the staging
  folder, which the next `pack` command and `pack list` remove.
- **Load** opens each file the same way (no link, regular file, inside the
  verified `<root>/packs/<id>/`, whose real path is checked to be a direct child
  of the real `<root>/packs/`), validates the bytes it read, recomputes the
  hash against `packs.lock`, and hands **those** bytes to the window as a
  `data:` URL.
- **Remove** checks the same real-path rule before deleting, and deletes only
  inside it; a link at `<root>/packs/<id>` is removed as a link, its target
  never touched.

Hash: SHA-256 over the sorted list of `path NUL size NUL sha256(bytes) LF`, paths
relative with `/`. It is taken over the extracted tree, whatever the source was,
so a folder, a zip and a listed source of the same pack give the same pin.

## Sources

| Source | How it arrives | When |
|---|---|---|
| bundled | in this repository, shipped with the app | Phase 1.2 (the built-ins) |
| folder | `agent-nexus pack add <folder>` | Phase 1.1 |
| zip | `agent-nexus pack add <zip>` | after O-C (zip reader) is answered |
| listed | `agent-nexus pack add <id>` from a registry file in this repository; an entry is added by PR, pinned to a commit and a hash, and its source links back | Phase 2 |
| unlisted URL | `agent-nexus pack add <url>` with a pinned hash and a warning that the source is unlisted | Phase 5 |

The registry's URLs are **install sources a person chose to list**, not sources
an idea came from. AGENTS.md § External sources does not apply to them: they
stay readable and are never encoded as `ENC1:` or removed by reflex.

## One loader

Built-in and installed looks go through one loader. The built-ins are expressed
as bundled packs in the same manifest shape, so a rule the loader enforces holds
for both, and a built-in that would fail it is a failing test, not a silent
exception. Two built-in facts the loader must meet before 1.2 can land: today's
sheets decode to 11,501,568 B each, so the in-app sheets at drawn size (boards
roadmap 1.4) come first; and two shipped themes use `exact`, which bundled packs
may carry.

The loader **validates again on every load** (see above): the packs folder is
writable by the person and anything they run, so a check at install time alone
proves nothing later. A pack that fails at load is skipped and listed with its
code, and a selected look from it falls back to the default.

**Memory.** A picker shows the first frame of a figure, decoded only while it is
on screen. A window holds at most 8 MB of decoded pack images at once (the
boards roadmap's budget for decoded images); past that, previews show the name.

## Store and the way out

| Path | Content |
|---|---|
| `<root>/packs/<id>/` | an installed pack, committed by one rename |
| `<root>/packs/.staging-*` | an install in progress; removed by the next `pack` command |
| `<root>/packs.lock` | JSON: per pack id the version, source, hash (above) and install time |

`<root>` is `$AGENT_SWITCH_HOME` or `~/.agent-switch`, as every Nexus store. The
paths get rows in `store-manifest.json` with a `delete_path` when the first
writer lands (Phase 1.1); until then nothing writes them.

Every way in has a way out:

- `agent-nexus pack remove <id>` deletes the pack's folder and its lock entry
  and leaves no file behind; it also removes an `unlocked` folder or a lock
  entry whose folder is gone. A selected look from it falls back to the default
  in the main window, the tray and the pet.
- `agent-nexus uninstall --force` (bare `uninstall` only shows the plan)
  removes the packs folder and `packs.lock` with the rest of the root.

Loading installed packs is a setting, **off by default**: with it off, only
bundled packs load and installed ones are listed as `not loaded`.

## Schedule

O-B (boards roadmap) was put to the AI council on 2026-12-10; both seats chose
option 1: this contract now, the installer and every later phase on triggers.
Phase 1 starts when any of these fires:

- the owner wants own figures or themes;
- an outside author asks to ship a pack;
- the next figure or theme is added to the app (it then arrives as the first
  bundled pack, through the loader of Phase 1.2).

Review date if none has fired: 2027-03-10.
