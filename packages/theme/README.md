# @event4u/theme

The design tokens of the event4u agent tools, the generators that turn them into
CSS, the theme role contract and the contrast check. A private workspace package:
it is not published, and the CLI tarballs of Agent Switch and Agent Nexus do not
contain it. The GUIs read it at build time.

## What is here

| Path | What |
|---|---|
| `tokens/event4u-agent-tokens.json` | The DTCG token source: `brand`, `color.dark`, `color.light`, `radius`. |
| `src/shadcn.mjs` | The shadcn block (HSL channels) both GUIs use. |
| `src/ac.mjs` | agent-config's `src/ui/tokens.css`, ported from its `tokens/build-ac.mjs`. |
| `src/contrast.mjs` | agent-config's WCAG check (`tokens/check-contrast.mjs`): accent family, body and muted text AA on every surface. |
| `src/themes.mjs` | Themes as data: the role contract, fixed status meanings, the text-on-surface contrast matrix. |
| `src/vite.mjs` | Vite plugin: puts the generated block in front of a GUI's `src/index.css`. |
| `bin/theme.mjs` | `shadcn` / `ac` (`--out FILE`), `check`. |
| `scripts/check-ac-copy.mjs` | Byte check of the token source against agent-config's copy. |

## Who writes the token source

Until the agent-config cutover (roadmap `road-to-agent-config-in-the-platform.md`,
step 6.2) agent-config's repository is the writer of
`tokens/event4u-agent-tokens.json`. The file here is a byte copy of agent-config's
`tokens/event4u-agent-tokens.json`: change it there first, then copy it here.
`node scripts/check-ac-copy.mjs` compares the two once agent-config sits at
`apps/agent-config/` in this repository, and reports "not checked" while it does
not.

## Using it in a GUI

```ts
// vite.config.ts
import { themeTokens } from "@event4u/theme/vite";
export default defineConfig({ plugins: [themeTokens(), react()] });
```

The GUI declares `"@event4u/theme": "workspace:*"` as a devDependency. The
stylesheet's own `:root` rules come after the generated block, so a value the GUI
sets itself wins.

## Themes

A theme is `{ name, scheme, roles }`. Every theme sets every role in
`ROLE_KINDS` (surfaces, lines, text, accent, status); info stays blue, warning
orange, error (`danger`) red and success green, in every theme. `defineTheme`
rejects a theme that breaks this. `test/themes.test.mjs` checks each text role on
each surface role against AA (4.5:1) in light and dark and lists the pairs that
are below it today, with their measured ratios.

## Checks

```sh
node --test test/*.test.mjs   # generators byte-identical, contract, contrast, plugin
node bin/theme.mjs check      # contrast, contract, agent-config copy
```
