# T3 Code fork layout

- `main` mirrors upstream `origin/main` (pingdotgg/t3code); no local commits.
- Each local feature is a branch `fork/<order>-<name>` based on `origin/main`.
  `fork/<order>.<n>-<name>` stacks on `fork/<order>-*` when it needs it.
- `fork/main` = `origin/main` + every `fork/*` branch merged in order. Build and run from it.
- Add a feature by creating a `fork/NN-name` branch off `origin/main`; drop one by deleting it
  (or when upstream ships the same change, the rebase empties it).
- `rerere` is on, so a conflict resolved once is replayed on the next sync.

Sync (from the `.claude/worktrees/fork-sync` worktree, never the main checkout):

```sh
git show fork-meta:fork-sync.sh > /tmp/fork-sync.sh && bash /tmp/fork-sync.sh
```

Guards: every `fork/*` branch has a test at the place the user meets the feature, listed in
`guards/manifest.json` (or a reason it needs none). They live here, not on the branches, so a
rebase never touches them. The sync runs them last and fails when a feature is lost. After
finishing a sync by hand, or for one branch, run them from a worktree on `fork/main`:

```sh
git show fork-meta:fork-guards.py > /tmp/fork-guards.py && python3 /tmp/fork-guards.py [fork/NN-name]
```

A new `fork/*` branch without an entry fails the run. When a guard fails, move the feature to
the code upstream uses now; change the guard only when the feature itself changed.

Publish to the public fork (remote `fork`, github.com/marginomargino/t3code) after a sync:

```sh
git push --force-with-lease --prune fork main fork-meta 'refs/heads/fork/*:refs/heads/fork/*'
```

The pre-split history of `main` is tagged `pre-fork-split-main`.
