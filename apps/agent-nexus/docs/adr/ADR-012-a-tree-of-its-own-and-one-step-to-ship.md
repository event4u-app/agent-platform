# ADR-012 — a session that changes code works in a tree of its own, and ships in one step

- **Status:** Accepted with amendments (2026-12-05) — `road-to-a-tree-of-its-own-and-one-step-to-ship` step 5.1.
- **Decided by:** the AI council under the owner's delegation for this run (one seat answered, openai; the second seat's key was refused; record `agents/runtime/council/responses/2026-12-05-adr012-tree.md`, gitignored). Amendments 1 and 3 below are the council's.
- **Owner answers it rests on:** OT1 = 2 (the repository default also applies to agent-config's
  implementation commands), OT2 = 3 (a typed ship message, prefilled, with a "Suggest" control),
  both 2026-12-05. The owner's words: worktrees as the base, native, easier to handle; one button
  for commit, push and the rest.

## Context

Three makers put worktrees in three shapes: Nexus beside the repository
(`<repo>.worktrees/<tool>-<timestamp>`, branch `agent-switch/<name>`, from local `HEAD`),
agent-config's skill in `.worktrees/<branch>`, Claude Code in `.claude/worktrees/`. agent-config's
cleanup knows the last two only, so a Nexus tree is never removable, and Nexus itself removes a
tree only when a start fails. Finishing is several acts: commit the staged set with a typed
message, then a second preview in `pr create`, which is also the only place a push happens. A tree
carries no branch in a handoff brief, because `gitFacts` read `.git/HEAD` as a folder.

## Decision

1. **One shape.** A tree lives at `<repo>/.worktrees/<name>` on branch `worktree-<name>`. The
   folder is kept out of `git status` through `.git/info/exclude`, never `.gitignore`. Trees of the
   old shape stay where they are and are listed as `nexus-earlier`; nothing is moved.
   *Amended by the council:* not `.claude/worktrees` while it is unproven how Claude Code manages
   that folder itself — a tool sweeping a tree with unpushed work there would lose it.
   `.worktrees/` is already a standard root of agent-config's cleanup, so a Nexus tree becomes
   classifiable without a registration, and no provider claims it. *Revisit-if:* a probe shows
   `claude --worktree` keeps Nexus's session id, settings and hooks and never removes a tree it did
   not make.
2. **Nexus makes the tree.** Until a probe shows that `claude --worktree <name>` keeps Nexus's
   session id, settings and hooks, Nexus makes the tree in that shape with `git worktree add` and
   starts the agent in it; it then copies what `.worktreeinclude` lists (gitignore syntax, only
   files that are listed and ignored), logging names, never contents.
3. **Placement is decided at the start.** A repository default ("new sessions get their own tree")
   and a per-start choice decide where a session works. *Amended by the council:* the default is on
   for a new installation; an installation that already started sessions keeps today's behaviour and
   is offered the default once, so nobody's next start moves without being asked. Turning it off,
   for one repository or everywhere, restores today's behaviour exactly; that is the rollback. An agent never
   opens a parallel tree nobody asked for (agent-config ADR-229 stands for that case); under OT1 the
   repository default also places agent-config's implementation commands, one task one tree. A
   `claude` typed into a terminal is never moved.
4. **Two starting points.** `fresh` (the remote's default branch, fetched with a time limit,
   falling back to the cached remote ref and then `HEAD`, and saying which) is the default; `here`
   (the current `HEAD`) is today's behaviour.
5. **Names from the task.** Session title or first prompt words, slugged, plus four characters; no
   model call; renamable in the ship preview before the first push.
6. **One task, one tree.** A session started from another (handoff, continue, rebind, resume in
   another account or provider) opens its parent's tree. A start where a live session already
   writes says so and offers a tree or to attach; it never refuses and never makes a second writer.
7. **Ship is one preview and one confirmation.** In a tree the session owns it takes every change;
   in a shared checkout only the staged set, and says why. The confirmation binds what the preview
   showed: tree content, branch, head, remote, ref, push URL and repository; any change refuses.
   Repository hooks run; if a commit hook rewrote files, the preview is shown again before the push.
8. **A lost answer is looked up, never repeated.** After a failed or timed-out push or `gh` call,
   Nexus reads the remote ref and the pull requests for the head and reports each stage `done`,
   `not done` or `unknown`; a second run resumes from the first stage not done. Nothing outward runs
   twice without a second confirmation.
9. **Removal exists once.** With agent-config installed, Nexus asks its proven set (ADR-295 there).
   Without it, Nexus removes one clean, merged tree per confirmation with `git worktree remove`
   without force. Nexus never deletes a branch, never removes a locked tree, never runs
   `git worktree prune`.
10. **Over MCP, `ship` is a plan.** The read tier returns the preview; no MCP verb executes it.
11. **No ports, databases or containers per tree** from Nexus; that is agent-config's recipe.

## Consequences

- A worktree is not a sandbox: trees share the object store, refs, hooks and credentials. The help
  and docs say so; containment belongs to the harness.
- Trees accumulate until merged; the Worktrees view and one "trees can go" item make the end
  visible, and removal stays behind a confirmation or agent-config's own setting.
- The default changes where new sessions start in a git repository. Turning it off for a
  repository restores today's behaviour exactly.
- Claude Code's own behaviour with `--worktree` is recorded per version; a version jump re-probes
  decision 2.

## Not decided here

- The push passing the harness's seam (harness 2.7) — when that seam exists.
- agent-config's side (restorable `.env`, the skill's default folder, the ADR-229 amendment under
  OT1) — in the agent-config repository.
