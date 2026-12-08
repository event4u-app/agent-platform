/** English copy — `prConfirm` namespace: the Create PR confirm's body (v3/adapter/PrConfirm.tsx). Keys are "prConfirm.<name>"; `{param}` interpolates;
 *  plural sets use the suffixes _one / _other. */
export const prConfirm = {
  "prConfirm.push": "Pushes {head} ({branch}, {commits}) to {remote} as {ref}{upstream}{at}, then opens a pull request{repo} with gh.",
  "prConfirm.commits_one": "{count} commit",
  "prConfirm.commits_other": "{count} commits",
  "prConfirm.upstream": "(sets its upstream)",
  "prConfirm.at": "at",
  "prConfirm.in": "in",
  "prConfirm.into": "Into, on {remote}",
  "prConfirm.baseAria": "Base branch",
  "prConfirm.title": "Title",
  "prConfirm.titleAria": "PR title",
  "prConfirm.uncommitted_one": "{count} uncommitted file stays out of it.",
  "prConfirm.uncommitted_other": "{count} uncommitted files stay out of it.",
  "prConfirm.reading": "the plan for {base} is still being read",
  "prConfirm.readingFix": "wait a moment, then confirm",
  "prConfirm.pickAnother": "pick another base",
} as const;
