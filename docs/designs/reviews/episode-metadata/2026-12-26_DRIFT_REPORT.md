# Castloop drift report — 2026-12-26

Revision `6928822` on `feature/episode-metadata`. Scope covers the approved Episode metadata feature, Phases A–F. Reproductions used synthetic local inputs, in-memory SQLite and simulated object storage.

## docs/designs/episode-metadata.md

*   **[High] Unexplained deviation**: H1. Withdrawal can succeed while interrupted first-release audio and artwork remain public.
    *   Design: docs/designs/episode-metadata.md:171–175,185 requires removal and purge of both roles including uncommitted public copies.
    *   Code: packages/worker/src/publication.ts:330–357 copies after setting publishing and before committing delivery references. After a hard interruption, packages/worker/src/acceptance.ts:191–198 replaces publishing with unpublished and packages/worker/src/show.ts:17–32 sets pending. Without prior references the cleanup guard at packages/worker/src/publication.ts:313–325 skips both roles. Simulating that post-copy state and submitting unpublish returned applied and unpublished with both keys still present. Deletion also lacks a matching guard for publishing.
    *   Priority: P0 because known URLs can keep serving withdrawn media without any reported failure.
    *   Proposed action: Code change — retain evidence of interrupted exposure through withdrawal or deletion, clear the affected Episode prefix and purge before reporting success. Test both operations without scanning every draft on each publication.

*   **[Medium] Unexplained deviation**: M1. Clearing a failed replacement previews audio removal even though the operation preserves audio.
    *   Design: docs/designs/episode-metadata.md:47–49,210–215,456–461 requires independent edits and consistent preview.
    *   Code: packages/worker/src/management.ts:143–154 treats every failed outcome as ineligible. packages/worker/src/show.ts:10–34 resets episode_cover_missing on the edit. After removing a replacement source before publication, preview of clearing artwork returned audio=remove. Acceptance and publication retained audio and returned published.
    *   Priority: P2 because misleading advice can deter a repair or misdirect an agent, though the actual repair is safe.
    *   Proposed action: Code change — share the failed-outcome rule between preview and mutation and assert both results.

*   **[Medium] Unexplained deviation**: M2. A retry after the Show cover fails can permanently pin an identical Episode image.
    *   Design: docs/designs/episode-metadata.md:42–46,97–101 requires byte comparison across distinct URLs and inheritance for matches.
    *   Code: packages/cli/src/import.ts:153–157,170–174,197,225–234 returns retained artwork before comparison. With two URLs for one PNG and only the first Show download failing, retry exited zero with equal digests and one custom cover.
    *   Priority: P2 because the duplicate persists through rebranding until the administrator clears the override.
    *   Proposed action: Code change — defer assigning distinct-URL overrides until the Show digest is available or reconcile retained matches while preserving manual edits.

*   **[Medium] Unexplained deviation**: M3. Independent schema failures collapse into one issue per TOML file.
    *   Design: docs/designs/episode-metadata.md:277–296,564–577 requires codes and counts per occurrence.
    *   Code: packages/cli/src/metadata.ts:25–38 stringifies validation exceptions and packages/cli/src/import.ts:216,238–253 records one import_invalid issue. Numeric title plus boolean author produced one error with two embedded schema findings.
    *   Priority: P2 because agents must parse message text to locate errors and summary counts understate corrections.
    *   Proposed action: Code change — preserve each structured schema issue and field path through local checks and private upload preflight.

*   **[Medium] Missing implementation**: M4. Several planned fault and boundary tests are absent.
    *   Design: docs/designs/episode-metadata.md:489–494,530–545 calls for import byte splitting, final-cover rejection, interrupted replacement cleanup and verification of failure notification.
    *   Code: packages/cli/integration/local-integration.test.ts:302–445 exercises lost registrations. packages/cli/test/import.test.ts:136–165 covers deduplication. Searches for 900_000, 900000 and rejected final artwork in packages/cli/test and packages/cli/integration found no import boundary or final-cover rejection assertions. packages/worker/test/publication.test.ts:80–177 injects feed failures for audio and tests a missing scheduled image without observing the notifier or interrupting a cover replacement.
    *   Priority: P2 because these omissions reduce regression detection in recovery paths.
    *   Proposed action: Code change — add focused fault tests alongside the relevant fixes, including an invalid last image that leaves no partial registrations.

*   **[Low] Unexplained deviation**: L1. HTML conversion diagnostics point at the author field.
    *   Design: docs/designs/episode-metadata.md:282–284,553–557 requires the issue path to survive annotation.
    *   Code: packages/domain/src/feed-inspection.ts:80–82 creates html_converted for descriptions. packages/cli/src/import.ts:195,220 appends :author to every notice. A synthetic link with a target attribute produced show.toml:author.
    *   Priority: P3 because the message identifies HTML but points readers to the wrong field.
    *   Proposed action: Code change — attach the field at the notice origin and test both Show and Episode paths.
