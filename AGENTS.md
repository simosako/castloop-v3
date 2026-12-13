# Agent Guide for castloop

castloop hosts podcasts in the administrator's Cloudflare account. Administrators use the standalone CLI to edit and publish shows; listeners retrieve feeds and episodes.

## CodeGraph in Git worktrees
- The `.codegraph/` index is local and untracked; only `.codegraph/.gitignore` is tracked. Initialize each newly created worktree with `codegraph init -y` before agent work.
- Never symlink/copy the database from another checkout or query that checkout's index for code being edited here. Index contents and daemon files belong to their worktree.
- The index is removed with its worktree; no separate cleanup is needed.

## Cloudflare operations
- Use the `cf` CLI for Cloudflare operations. See the [Cloudflare CLI documentation](https://developers.cloudflare.com/cf/).
- For a disposable end-to-end Cloudflare check, follow the [automated live test instructions](docs/verification.md#automated-cloudflare-test) and run `bun run test:live`. This creates real resources and briefly publishes test media.

## Project documentation
- Keep `README.md` and `README_ja.md` at the repository root as user-facing entry points.
- Keep installation, deployment, operations and verification guides in `docs/`.
- The authoritative MVP design is `docs/designs/castloop-mvp.md`. Update it when an approved design decision changes; do not treat brainstorming notes or review reports as current specification.
- Put design reviews and Goldfish review reports in `docs/designs/reviews/`. See the [CLI management reviews](docs/designs/reviews/cli-management/) for the extension.
- Put EGM brainstorming, alternatives, decision history and other working notes in `docs/designs/working-notes/`. Preserve useful history, but label superseded proposals clearly and link to the authoritative design.
- Use the [approved CLI management design](docs/designs/cli-management.md) for the CLI extension for people and agents. It takes precedence over the MVP design where the extension changes behavior. Keep the [concepts brief](docs/designs/working-notes/cli-management/concepts_brief.md) as decision history.
- When moving or adding documentation, update relative Markdown links and this guide so agents can find the current source of truth.

- Follow the [Castloop agent guide](skills/castloop/SKILL.md) when managing an installation through the CLI.
