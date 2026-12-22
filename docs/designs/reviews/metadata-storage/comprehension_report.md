## What this proposes

Each Show will store immutable metadata versions in SQLite, with separate references for current edits and successful publication. The CLI will exchange canonical TOML through protocol 2, and routine publication will verify only changed media. A fresh deployment is required. Administrators can rewind a Show, review the result and confirm a batched rebuild of public delivery.

## How the existing system works, per this document

Each Show already has a Durable Object, but editable TOML and private media live in R2. Rebuilding RSS reads every active Episode’s metadata and checks every complete Episode’s audio, exceeding the Free plan’s request budget for large archives. Castloop currently supports JSON export and file-based restore.

- **Major — Restore hold and interrupted rewind, lines 127–140, 204, 229–230, 348–351.** The administrator must inspect an uncertain rewind before proceeding. The document says the marker alone cannot establish completion, yet identifies no other evidence to inspect or safe next action when the undo bookmark is missing. Explain how an administrator distinguishes a completed rewind from a pending or failed one and how each outcome affects resume or undo.
- **Major — Draft acceptance, lines 58–65, 209–212, 308, 318.** The CLI checks schema before upload, while storage accepts invalid drafts. The boundary between rejected input and accepted publication issues is unclear. Give one example of each and identify which validation step makes the decision.
- **Nit — Episode status, line 181.** The schema retains an “existing six-state status” without naming the states or linking directly to their definitions. A reader cannot tell how that status relates to publication intent and delivery outcomes.
- **Nit — Backup options, lines 120–121.** The list begins at B and ends at C. Remove the letters or identify option A so readers know whether an option is missing.

Read the persona instructions and both requested ranges of `metadata-storage.md` in full. No read failures or edits.
