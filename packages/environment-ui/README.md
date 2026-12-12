# @event4u/environment-ui

The environment views both windows show: `EnvironmentCard`, `StartDialog` (with
`LifetimePicker`), `Overview` and `SettingsPage`. Agent Environment's own window
(`apps/agent-environment/gui`) imports them; Agent Nexus's window phase
(`apps/agent-nexus/agents/roadmaps/road-to-environments-started-from-nexus.md`,
Phase 2) consumes them instead of drawing its own (decision D15 of
`agents/roadmaps/road-to-an-environment-every-tree-can-start.md`).

- **Data in, actions out.** Props are the shapes `agent-environment … --json`
  prints (`src/contract.ts`, mirrored from
  `apps/agent-environment/docs/contracts/environment.md`); every action is a
  callback the window turns into a CLI call. An action without a callback is
  not shown.
- **No product code.** Nothing here imports Nexus, Switch or the CLI;
  `scripts/check-boundaries.mjs` refuses it.
- **Languages.** Every visible text goes through this package's own `t()` / `tp()`
  with English and German tables (`src/i18n/`). The window sets the language with
  `setEnvironmentUiLanguage(lang)`. `src/i18n/lint.test.ts` fails on inline text.
- **A person's act.** `StartDialog` offers a lifetime of `never` only with
  `person` set; the window decides who its caller is.
- **Styling.** Tailwind classes on the shadcn tokens both windows define
  (`bg-card`, `border-border`, `text-muted-foreground`, `bg-primary`); the window's
  Tailwind `content` includes this package's `src/`.

```bash
pnpm --filter @event4u/environment-ui test   # tsc, then the component tests (vitest, jsdom)
```
