---
name: podaerie
description: Inspect and manage podcast Shows, Episodes, schedules and delivery using the PodAerie CLI (`podaerie` / `podae`) in a configured administrator workspace.
---

# Manage a podcast with PodAerie

Use the installed CLI (`podaerie` or shorthand alias `podae`) from the intended workspace. Keep credentials and private metadata out of reports. For Show editorial guidance (`production/<show-id>/GUIDE.md`), use `podaerie-editorial`. For Episode production drafts and optional local transcription (`production/<show-id>/episodes/<episode-key>/`), use `podaerie-produce`. See [operations](https://github.com/simosako/podaerie/blob/main/docs/operations.md) for command examples.

For [offline RSS import](https://github.com/simosako/podaerie/blob/main/docs/migration-and-restore.md#prepare-a-podcast-from-another-host), use a fresh directory and an explicit IANA timezone (or run `podaerie import` inside the configured workspace). Retry against the saved snapshot only while the source stays unchanged. Start fresh if it changes. Inspect `podaerie check --local --json`. Never substitute ordinary push for import upload. Keep Show publication off until upload verification succeeds and the administrator explicitly approves publication.

Use `podaerie import upload --json` in the original workspace. Require exit 0 and zero unresolved items. Retry the same command on interruption. Stop on changed targets, conflicts or uncertain identities. A full rebuild needs separate downtime approval before using `--yes`. After interruption use `podaerie recover <show> --rebuild` with approval.

Check `podaerie show redirect-status <show> --json` before outgoing migration. Review drafts and resolve schedules. Obtain explicit approval for each start, cancel or finish, including the exact destination or URLs to retire. If an active custom-domain rule is missing, obtain confirmation before repeating start with the same destination to recreate it. During forwarding keep the Show read-only and preserve its media. Retry only the pending transition. With explicit approval, you may also cancel a pending start if the destination becomes unavailable. After finish, pull the stopped Show before editing. See [host transfer](https://github.com/simosako/podaerie/blob/main/docs/migration-and-restore.md#move-to-another-podcast-host).

1. Discover IDs with `podaerie show list --json`. Check partial errors and deletion. Run `podaerie show info <show> --json` before interpreting Episode status. Inspect `data.publish`, `restore_hold` and `withdrawal`. A stopped Show or restore hold blocks release. If withdrawal is incomplete, warn that listeners may still have access. Never infer access from Episode status alone.
2. Find the next reservation with `podaerie episode list <show> --status scheduled --sort oldest --limit 1 --json`. Use `--search` for title substrings. For description searches, inspect local TOML after a workspace pull, checking for local changes and backups. Read the specific target with `podaerie episode info <show> <episode> --json`.
3. For direct edits use the target's `data.sha256` as `--if-hash`. Preview with `--dry-run --json`, check the resolved UTC instant and consent, then submit the same arguments without `--dry-run`. Never auto-push dirty files. On conflict reread, compare and revisit the proposed change. Ask the administrator before withdrawing public content. Use `--force` only for explicitly authorized rescheduling of a published Episode. Show stop requires explicit `--yes` in JSON mode.
4. Read the JSON result, exit code, issues and next action. Preserve uncertain operation IDs for `podaerie operation retry <id>`. For accepted changes with unfinished delivery inspect `podaerie check --show <show> --delivery --json` before recovery, or use `podaerie check --delivery --episode <episode> [--show <show>] --json` to verify one specific Episode's RSS GUID, enclosure URL, audio HEAD, and `bytes=0-0` range response (`bytes=0-0` does not verify full audio playback).
5. Treat `unchanged` as success. On exit 1, check acceptance, delivery, local refresh and `receipt_retained` separately. For an accepted edit with a local error, preserve edits, fix the local problem and follow `next_action` with the original operation ID. Never issue a fresh edit to repair local state. A skipped refresh calls for inspection and pull.
6. Unresolved delivery failures block rescheduling even after edits. Recovery uses the latest accepted intent and may publish a due Episode immediately. If it must stay private, obtain authorization to unpublish it, verify the saved intent and confirm withdrawal before rescheduling. Use `podaerie recover <show> --episode <episode>` for failed Episode withdrawal or `podaerie recover <show>` for failed Show withdrawal. Check the outcome again before continuing.

| Episode status | Interpretation |
| --- | --- |
| draft | Publication off, preparation incomplete |
| unpublished | Ready, publication off |
| scheduled | Waiting for release, possibly overdue |
| publishing | Started, completion unconfirmed |
| published | Audio and feed inclusion confirmed at release |
| error | Inspect validation or delivery failure |

The scheduled instant is the earliest start. Processing and podcast app refresh can add delay. Never resubmit solely because the time has passed. A successful reservation exits 0. It does not prove delivery.

## Storage and recovery

For Episode credits and images, inspect `data.author` and `data.artwork` in Episode info. Each has a `value` and a `source` of `show` or `episode`. Preserve inheritance unless explicitly asked to override it. Combine `--author` or `--clear-author` with other updates, including `--clear-artwork`. To add or replace an image use `podaerie episode upload-cover <show> <episode> <file> --if-hash <sha256> --json` with a fresh hash. Upload has no dry run. On conflict inspect the selection again, including same-name replacements. Never retry blindly.

For import diagnostics read individual `issues` and `summary` counts. Explain `author_email_removed` without quoting private contact data. Use a new directory for incompatible inventories. Count an extra copy per explicit Episode image when planning publication.

Use a protocol 4 CLI with a matching installation. If `podaerie doctor` reports a non-fatal version-drift warning (`worker_version_outdated`, `worker_version_unknown`, or `cli_version_outdated`), run read-only `podaerie upgrade --check --json` to inspect CLI, Worker, and optional tool versions. Never run `npm install -g` or `npx skills update` automatically; ask for explicit user approval for manual CLI/skill updates and hand off Cloudflare Worker updates (`podaerie upgrade --dry-run` / `podaerie upgrade` or `podaerie setup --update`) to `podaerie-setup`. SQLite is authoritative. Pull regenerates TOML. Preserve local edits and compare conflict backups before pushing. For failed delivery inspect `podaerie check --show <show> --delivery --json` and retry with `recover` after fixing the cause.

Inspect `podaerie restore <show> --status --json` after a disconnect. Follow `data.allowed_actions`. Never replay a rewind automatically. Only use `restore --undo` when available and authorized. Obtain explicit approval for downtime and potential republication before `recover <show> --rebuild` or `restore-resume <show>`. A new attempt verifies media and starts over. After release run `show redirect-status <show> --json` and `check --show <show> --delivery --json`. Stop on unexpected routing. Pull fresh metadata before editing. Database recovery cannot replace missing private R2 objects. See the [recovery guide](https://github.com/simosako/podaerie/blob/main/docs/migration-and-restore.md).
