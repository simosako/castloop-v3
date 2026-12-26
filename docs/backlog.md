# Castloop backlog

These items follow the [release criteria](../AGENTS.md#development-and-release-decisions).

## Next improvement — Episode author credits

Accepted for development after v0.4.0. Extend [podcast migration](designs/migration.md) with one optional Episode `author` display name.

- Keep Show `author` and its channel `itunes:author` output. An Episode without an explicit credit inherits the Show author for display and omits the item credit in RSS. Emit an explicit Episode credit as `dc:creator` with the Dublin Core namespace.
- During import, prefer `itunes:author`, then `dc:creator` for Shows. Reverse that order for Episodes. Use plain `author` only as a fallback display name. Never infer a public credit from an email address or administrator contact.
- Preserve explicit Episode credits even when they match the Show author so future Show edits cannot change historical credits. Warn on conflicting names within the same scope. Matching duplicates and different Show and Episode credits are normal.
- Test TOML round trips, CLI inspection and editing, private import upload and generated RSS. Verify that clearing a credit restores inheritance. Migration of existing Castloop databases is out of scope for this release.
- Repeat the local import against the same 36-Episode snapshot. Expect all 37 author warnings to disappear while the 36 artwork and two HTML warnings remain. Use synthetic fixtures in version control.

## Next improvement — Optional Episode artwork

Accepted for development after v0.4.0. Allow one optional cover per Episode. Use Show artwork when no Episode artwork is specified. Support upload, replacement and removal, and emit item-level `itunes:image` for custom covers.

- On import, skip duplicate Show artwork when URLs match or downloaded bytes match. Preserve distinct artwork. The same 36-Episode snapshot should produce no artwork warnings or additional artwork downloads.
- Include Episode covers in publication copy counts, rebuilds, withdrawal and recovery.
- Reuse the CLI Show cover checks during import, local validation and before uploading. Reject invalid files before writing to R2. A failed upload leaves existing metadata, artwork and publication unchanged.
- Stage the file in private R2, then register the asset and set Episode `artwork` in one Show DO SQLite transaction. Removing the override restores Show artwork.
- Allow direct TOML edits. Check the selected asset against the requested filename and validated metadata on push and at publication, including scheduled releases. Reject a push selecting a missing, invalid or mismatched cover before saving. Preserve existing metadata and delivery. If the selected cover fails validation at publication, block that Episode. Only an omitted override inherits Show artwork. Avoid decoding images in the Worker.

## Next improvement — Import diagnostics

Accepted for development after v0.4.0. Apply these rules consistently to `import`, `check --local` and `import upload`.

- Use `error` for problems that block upload, `warning` for potential information loss or unexpected changes, and `info` for routine conversions. Warnings and information alone leave the exit code at zero. Omit redundant author and artwork notices.
- Show all errors individually. Group warnings and information by cause, with counts and affected Episode numbers for small groups. Fall back to Episode IDs when numbers are unavailable.
- Keep individual issues in `--json`, add stable machine-readable codes and include a `summary` with counts for each severity.
- Preserve individual validation issues through remote verification. Stop on fatal failures such as lost connectivity or failed authentication and report the failure together with earlier issues.
- Support `--verbose` for ungrouped human-readable details.
- Distinguish RSS position from Episode number in both formats. On the 36-Episode snapshot, positions 17 and 18 correspond to Episodes 20 and 19. After all three improvements, expect zero errors, zero warnings and two informational notices for removed HTML link attributes.

## Deferred from v0.2.0

The IDs refer to the [CLI management review at 9a5295b](designs/reviews/cli-management/2026-12-13_DRIFT_REPORT.md#cli-managementmd--recheck-at-9a5295b).

| Priority | Finding | Impact and workaround | Revisit when |
| --- | --- | --- | --- |
| P2 | H1 | Interrupted `restore-resume` can leave imported Episodes marked published before delivery is rebuilt. Verify the actual feed and audio, then use [delivery recovery](operations.md) if needed. | Extending restore or investigating an interrupted rebuild. |
| P2 | M1 | Resuming a restored Show can label a ready disabled Episode as draft. Check its metadata and audio before editing. | Updating restore readiness checks. |
| P3 | L2 | Some withdrawal and executor failure logs lack scheduling or operation context. Correlate by Show and event time. | Improving diagnostics or investigating a failure with missing context. |
