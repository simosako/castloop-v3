# Agent Guide for PodAerie

PodAerie (renamed from Castloop / `simosako/castloop-v3` to PodAerie / `simosako/podaerie` in v0.7.0) hosts podcasts in the administrator's Cloudflare account. Administrators use the Node.js CLI (`podaerie` / `podae`, published on npm as `@podaerie/cli`) to deploy, edit, and publish shows; listeners retrieve feeds and episodes.

Historical records—including older design docs (such as `docs/designs/castloop-mvp.md`), reviews, working notes, verification logs, pre-v0.7.0 release notes, OpenSpec archives/older specs, and local checkout directory names—still contain `Castloop` / `castloop` / `castloop-v3`. Leave historical records intact, and always use current PodAerie names and identifiers (`podaerie` / `podae`, `.podaerie/`, `~/.config/podaerie/`, `PODAERIE_*`, `PodAerie-Protocol`) in code, new specs, and current documentation.

## Development and release decisions

Design for one administrator running a lightweight podcast service on Cloudflare's free tier. Favor practical, maintainable solutions. Allow temporary inconsistencies when retrying from the beginning can restore the intended state. Avoid complex safeguards for unlikely combinations of failures.

### Choosing a workflow

- Use **OpenSpec** as the sole SDD workflow (`openspec-explore` when requirements are open, then `openspec-propose`, `openspec-apply-change`, verification, and `openspec-archive-change`). Do not invoke EGM skills for new work.
- For documentation, development guidance, internal refactors and fixes that restore specified behavior, use a focused diff and relevant checks. An OpenSpec change is optional.
- For new features and changes to observable behavior, use an OpenSpec change: agree on the proposal, design, and acceptance scenarios before implementation, track work in `tasks.md`, verify the scenarios, and archive the change after verification.
- Choose review depth by the consequences of failure. For routine changes, review the diff and test the affected behavior.
- For high-risk changes—those that could lose data, expose credentials, publish unintentionally, or make recovery difficult—run one lightweight independent review (separate agent or model) of the OpenSpec artifacts (or change plan) before implementation and one spec-vs-diff review afterward, even for a small fix. Reflect accepted feedback directly in the OpenSpec artifacts, code, or PR rather than creating separate review report directories.
- After fixes, retest affected behavior. Repeat a full review only for a material change in scope or risk, or at the user's request.

### Specification ownership

- Use current requirements in `openspec/specs/` for behavior they cover. For uncovered behavior and architectural constraints (such as Worker protocol, storage schema, and delivery internals), follow the approved designs listed below in their documented order of precedence. A proposal describes pending changes until archived.
- When changing behavior currently specified only in `docs/designs/`, capture the new or modified requirements in `openspec/specs/` as part of the OpenSpec change and note or link the superseding spec in the affected design doc. Resolve unexplained conflicts with the maintainer before implementing disputed behavior. Keep historical reviews, working notes, and archives intact.

### Release decisions

- Triage findings by likelihood, user impact, recoverability and cost of repair. Reviewer severity labels alone do not set release priority.
- P0 covers data loss, credential exposure and unintended publication. P1 covers broken core workflows in ordinary use or failures that are difficult to recover from. Resolve both before release.
- Defer recoverable edge cases (P2) to the [backlog](docs/backlog.md). Accept minor inconveniences or wording differences (P3), or clarify the documentation. Revisit deferred work when usage or evidence changes its priority.
- Development is complete when automated and live tests pass and no P0 or P1 findings remain. Outstanding P2 and P3 items do not require another review.
- Handle routine fixes, tests, documentation clarifications and triage independently. Consult the maintainer before changing user-facing behavior, architecture, dependencies, external services, operating costs or security, or adding substantial complexity.

## CodeGraph in Git worktrees
- `.codegraph/` (and `.codegraph-*/`) is local and gitignored; each worktree owns its own index and daemon files.
- When you create a Git worktree or start working in a worktree that does not yet have `.codegraph/codegraph.db`, run `codegraph init -y` inside that worktree before exploring or editing code.
- Never symlink or copy `.codegraph/` from another checkout, and never query another checkout's index for code being edited in the current worktree.
- Removing the worktree removes its index; no separate cleanup is needed.

## Browser verification
- When verifying web pages, HTML output, or UI changes, browser verification is encouraged; use an available integrated browser tool (rather than downloading standalone browsers) when one is present.

## Cloudflare operations
- Use the `cf` CLI for Cloudflare operations. See the [Cloudflare CLI documentation](https://developers.cloudflare.com/cf/).
- Keep `cf` and `wrangler` strictly outside published runtime `dependencies`, `optionalDependencies`, and `peerDependencies`; users install `cf` globally themselves (`npm install -g cf`).
- For a disposable end-to-end Cloudflare check, follow the [automated live test instructions](docs/verification.md#automated-cloudflare-test) and run `npm run test:live`. This creates real resources and briefly publishes test media.

## Dependency and release maintenance
- Use explicit semver ranges or exact pins in every `package.json`; never use `"latest"` (enforced by `npm run check:repo`).
- Keep `compatibility_date` aligned across all three Worker Wrangler configs (`packages/worker/wrangler.jsonc`, `packages/worker/wrangler.copier.jsonc`, `packages/delivery/wrangler.jsonc`).
- Bump release versions in lockstep across the root, versioned workspaces, and `package-lock.json` with `npm run version:bump -- <x.y.z>`, then verify with `npm run check:repo`.
- Dependabot (`.github/dependabot.yml`) opens monthly grouped minor/patch PRs with cooldowns (7d patch / 14d minor / 60d major for npm; 14d for GitHub Actions; keeping `sherpa-onnx-node` and major updates separate, and ignoring `@types/node` majors for Node 22 LTS), while `.github/workflows/maintenance.yml` runs weekly Node 22/24 verification, pack smoke tests, and `npm audit --omit=dev --audit-level=high`.

## Project documentation
- Keep `README.md` and `README_ja.md` at the repository root as user-facing entry points.
- Keep installation, deployment, operations and verification guides in `docs/`.
- Treat `docs/designs/reviews/` and `reviews/` as historical, read-only records from earlier EGM reviews; do not add new EGM or Goldfish review reports.
- Keep `docs/designs/working-notes/` for historical decision records and occasional research/benchmark notes (such as the transcription studies below); do not treat working notes or review reports as current specification.
- The authoritative MVP design is `docs/designs/castloop-mvp.md` (for areas not yet covered by `openspec/specs/`). Update or link to superseding OpenSpec specs when an approved design decision changes.
- See the [local transcription spec](openspec/specs/local-transcription-cli/spec.md) and the [local transcription and speaker diarization study](docs/designs/working-notes/transcription/local-diarization.md), [external API comparison](docs/designs/working-notes/transcription/external-apis.md), [CLI subscription comparison](docs/designs/working-notes/transcription/cli-subscriptions.md) and [transcription benchmark results](docs/designs/working-notes/transcription/experiment-results.md) for current requirements, candidate tools, license checks and experimental findings (shipped in v0.9.0 as optional `@podaerie/transcribe` with local `sherpa-onnx` + `SenseVoice` and BYO transcript files for titles/summaries/show notes; full verbatim transcript publishing remains out of scope).
- See [delivery domains](docs/delivery-domains.md) and the [Japanese guide](docs/delivery-domains_ja.md) for workers.dev and R2 custom-domain differences.
- See the [host transfer guide](docs/migration-and-restore.md) and [migration tests](docs/verification.md#podcast-migration). Use the [approved migration design](docs/designs/migration.md) for RSS import, native audio formats and outgoing feed redirects. The existing `delivery migrate` command changes the delivery domain within PodAerie. Keep the [migration brief](docs/designs/working-notes/migration/concepts_brief.md) and [draft](docs/designs/working-notes/migration/design_draft.md) as decision history.
- Use the [approved CLI management design](docs/designs/cli-management.md) for the CLI extension for people and agents. It takes precedence over the MVP design where the extension changes behavior. Keep the [concepts brief](docs/designs/working-notes/cli-management/concepts_brief.md) as decision history.
- See the [release notes](docs/release-notes.md) for release details and the [recovery guide](docs/migration-and-restore.md) for operating instructions.
- Use the [approved SQLite metadata design](docs/designs/metadata-storage.md) for schema 2, protocol 2, media verification, Show discovery and PITR. It supersedes conflicting storage and recovery rules in the MVP and CLI designs.
- Use the [approved Episode metadata design](docs/designs/episode-metadata.md) for the v0.5.0 changes to credits, artwork, import diagnostics, protocol 4 and storage schema 4. See the [review decisions](docs/designs/reviews/episode-metadata/goldfish_review_report.md).
- When moving or adding documentation, update relative Markdown links and this guide so agents can find the current source of truth.

- Use the lifecycle agent skills for PodAerie workflows:
  - [podaerie-setup](skills/podaerie-setup/SKILL.md) for initial Cloudflare deployment (`podaerie setup`) and Worker updates (`--update`).
  - [podaerie-onboarding](skills/podaerie-onboarding/SKILL.md) for creating a new Show and publishing the first Episode.
  - [podaerie-migrate](skills/podaerie-migrate/SKILL.md) for RSS import, warning triage, upload verification and host transfer.
  - [podaerie](skills/podaerie/SKILL.md) for day-2 Show/Episode operations, schedules and recovery through the CLI.
  - [podaerie-editorial](skills/podaerie-editorial/SKILL.md) for creating, consulting and revising Show editorial guidance (`production/<show-id>/GUIDE.md`).
  - [podaerie-produce](skills/podaerie-produce/SKILL.md) for per-Episode production workspaces (`production/<show-id>/episodes/<episode-key>/`), BYO transcript reuse, optional consented local transcription (`@podaerie/transcribe` / `podaerie-transcribe`), and Episode drafting.
