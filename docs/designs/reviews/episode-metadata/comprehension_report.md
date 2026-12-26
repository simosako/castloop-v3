## What this proposes

Episodes inherit Show credits and artwork unless an administrator or imported feed supplies an override. Import preserves explicit credits and treats artwork matching the Show cover as inherited. The CLI will verify private uploads, report individual issues and require explicit publication. The release requires fresh storage and a new import workspace.

## How the existing system works, per this document

The importer can discard distinct credits and covers while warning about repeated values. Upload may stop at the first error or combine several problems into one message. The CLI stages private media in R2, and a Show Durable Object accepts metadata in SQLite. Publication copies media to public storage and writes the feed.

- **Major** — `docs/designs/episode-metadata.md` (lines 224–238, Credit selection and RSS output), “usable name.” The rule excludes bare addresses but leaves mixed values such as `Guest <guest@example.org>` ambiguous. Readers cannot tell whether each source field should yield a stripped name or be skipped. This affects both public attribution and contact privacy.
- **Nit** — `docs/designs/episode-metadata.md` (lines 171–177, Public artwork and publication), “confirmed CLI rebuild flow.” The threshold is clear, but the document gives no command or direct link explaining how an administrator confirms the rebuild when publication exceeds 101 copies.
- **Nit** — `docs/designs/episode-metadata.md` (lines 518–521, Verification plan), “saved 36-Episode snapshot.” The historical trial is linked, but the plan does not identify the input artifact or explain how a new contributor can obtain it while keeping real media out of Git.

Read the comprehension persona first, then the complete active design, lines 1–530. No other files were read or changed.
