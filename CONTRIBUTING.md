# Contributing

Thanks for helping with simple-hammer-editor. This page covers how the branches work and how to get a change in.
Setup (Node, the game install, the Alien Swarm SDK) is in the [README](README.md).

## Branches

- `main` holds released versions only. Each release is tagged `v<version>`. It is the default branch on GitHub,
  so a fresh clone opens on the latest release.
- `dev` collects finished work. Start from here.
- New work goes on its own branch from `dev`:
  - `feature/<short-name>` for new features or changes
  - `fix/<short-name>` for bug fixes

`main` and `dev` are protected on GitHub: changes reach them through a pull request.

## Getting started

    git clone https://github.com/LuukKnippenberg/simple-hammer-editor.git
    cd simple-hammer-editor
    git switch dev
    npm ci
    npm run dev        # http://localhost:5190

## Making a change

1. Update `dev` and branch from it:

       git switch dev
       git pull
       git switch -c feature/my-change

2. Make the change. Run `npm run check` (typecheck and tests) before you push.
3. Add one line to `CHANGELOG.md` under `## Unreleased`, in the right group (`### Added`, `### Fixed` or
   `### Changed`). Write it for someone who uses the editor, for example "Fixed roads losing their kerbs after
   undo". Leave out file and function names.
4. Push your branch and open a pull request into **`dev`**. GitHub suggests `main` as the base, so change it to
   `dev`.
5. After review it is merged into `dev`, and the branch is deleted.

Releases (merging `dev` into `main`, the version bump and the tag) are done by the maintainer.

## Switching branches

Everything happens in one folder; `git switch` changes what you see.

1. Stop `npm run dev` and close the desktop app.
2. Commit or stash your changes (`git stash -u`).
3. `git switch <branch>`
4. If `package-lock.json` changed, run `npm ci`.
5. `npm run dev` again.

Your `editor.config.json`, autosaves (`.autosave/`), your own maps in `maps/` and compile output are not tracked by
git, so they stay the same on every branch. Build output (`dist/`, `out/`) does too: rebuild it after a switch
before you use it.

## Maps and screenshots

`maps/` and `docs/screenshots/` are allow-lists in `.gitignore`: the editor saves there, but only the listed example
maps and linked images are committed. To commit a new example map or a screenshot a doc links, add a `!` line for it
to `.gitignore`.

## Commits

Short, plain commit messages that say what changed. One topic per branch keeps reviews quick.
