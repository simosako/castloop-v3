# Moving a podcast into or out of Castloop

> For the approved specification, see the [migration design](../../migration.md). This document records the design process.

* **Author:** Akira Shimosako
* **Date:** 2026-12-13

## Overview

One administrator wants to move an existing public podcast without losing followers or making old episodes appear new. Keep the process inexpensive on Cloudflare and easy to rerun. The initial example is [OTF Talk](https://anchor.fm/s/f95e6290/podcast/rss) on Spotify for Creators. The observed feed had 36 items in two seasons, distinct non-permalink UUID strings, HTML descriptions, one shared episode image and about 1.50 GB of advertised MPEG audio.

## Analysis

The maintainer accepted three decisions after the Goldfish review.

1. Only the import path accepts source GUIDs in their original form. Ordinary Episode creation keeps its existing rules.
2. Save the original RSS locally. Keep a local import file that maps source GUIDs to Castloop Episode IDs, paths and file hashes. Retries must preserve edited TOML and avoid duplicate registrations.
3. Make the Show read-only on the server before enabling redirects. After an interruption, rerunning the same command must complete the requested change safely.

The sections below explain these decisions and suggest implementation and test details for the design draft.

### Preserve episode identity

All 36 sample GUIDs fail the [Worker’s creation check](../../../../packages/worker/src/show.ts#L277), which expects a UUIDv4 URN. Adding a prefix would change the GUID. The [RSS renderer](../../../../packages/domain/src/rss.ts#L78) also fixes `isPermaLink` to false.

Keep ordinary creation rules and add an import path that carries the original GUID and its meaning through storage, editing, export, restore and RSS generation. Distinguish old Castloop records (false) from imported GUIDs with an omitted attribute (RSS defaults to true). Test explicit true and false, missing or duplicate GUIDs, and edits from older clients. Flag ambiguous identities for the administrator.

In a local test of the OTF Talk Show and 36 Episode descriptions, only episodes #19 and #20 failed `renderDescription`. Removing just `target` and `rel` from links in memory preserved the link text and destinations. All 37 descriptions then passed HTML validation. This is a candidate conversion to report as a warning. No audio was downloaded.

### Make retries predictable

On retry, show the directory and use the saved RSS. Check hashes to detect and preserve edited TOML. Reuse existing metadata, media upload and [operation receipt handling](../../../../packages/cli/src/operations.ts#L98-L131). Compare one remote inventory with the snapshot, limit parallel uploads, skip verified media and check completeness at the end. This adds local hashing and bookkeeping but avoids rescanning the archive after every upload.

Report completed, skipped and unresolved counts against the snapshot total. For each unresolved item, give the stage, operation ID if available and exact next command in text and JSON. Distinguish resuming a snapshot from starting a fresh import.

### Keep forwarding and Show state consistent

The server can block writes before a zone rule takes effect. Recheck schedules and lock the Show before enabling forwarding. Record pending changes and keep the lock through any interruption until cancellation or finish is verified. Let the administrator rerun the same command to repair the affected Show. Checking actual state adds API reads. A partial change may temporarily delay edits. The aim is to finish a transition by rerunning the command without a background service.

Have `redirect-status` compare the server lock and intended destination with the applicable Worker or zone rule and the public response. Inspect the HTTP status and `Location` without following the redirect. Explain any mismatch and how to retry. Before finish, list the URLs that will stop working and warn that listeners may still depend on them. Reuse existing withdrawal and recovery logic for finish.

## Goals vs. Non-Goals

The following scope is agreed.

- Import a single public RSS snapshot with `castloop import <url>`. Download audio and cover locally, generate Show and Episode TOML and validate offline. Keep original GUID values and semantics, publication instants and season and episode numbers. Convert what can be converted, warn about lost information, report errors requiring judgment. Keep successful downloads, retry incomplete files and protect edited TOML. Support `castloop check --local`. No Cloudflare writes. If the source changes, start in a fresh directory. Document this in user and agent guides.
- Use `castloop import upload` to register the complete import in a new unpublished Show. Retry missing work. Keep eligible episodes enabled. Verify completion before the administrator separately publishes the Show, tests the feed and directs the old host to redirect listeners.
- To leave, verify the destination RSS and ask for confirmation. Reject scheduled episodes, warn about drafts. Start a Show-specific HTTP 301 for the feed only. Retain old MP3s and images. Enforce read-only mode on the server including scheduled changes. Allow reads and backup. Support show redirect, redirect-status, redirect-cancel and redirect-finish. Cancel restores local delivery but cannot undo cached redirects. Finish stops forwarding and public delivery, retaining private data. No automatic expiry.
- Automate workers.dev and custom-domain delivery. Use the existing delivery Worker for workers.dev and CLI-managed Cloudflare Single Redirects for custom domains, with extra CLI permissions scoped to the zone. Preserve unrelated rules. No permanent new delivery service.

Out of scope are ongoing synchronization, merging into an existing Show, publishing automatically, controlling the former host and reversing redirects cached by clients.

## Alternatives Weighed

- Regenerating GUIDs would simplify creation but could make old episodes appear new.
- Refetching the live feed on each retry could mix two versions of a Show and overwrite edits.
- Stopping a Show when forwarding begins would withdraw the media that listeners still need.
- A dedicated forwarding service would add a permanent deployment to maintain.

## Key Decisions & Staging for Next Steps

The agreed workflow separates local conversion, upload and explicit publication. Forwarding can remain active indefinitely. Only finish retires the old public media.

Suggested design and test order follows.

1. Compare a generated feed against the original snapshot for identity, dates, numbering and item count. Interrupt a download and edit TOML before retrying.
2. Interrupt registration after a remote write. Verify a retry produces one complete unpublished Show with no duplicate Episodes or unnecessary transfers.
3. Exercise start, cancel and finish on each delivery path. Interrupt each transition, verify write restrictions and media availability, then retry and check the public response and unrelated rules.

**Review status**

| Lens | Status |
| --- | --- |
| Design | Completed |
| Codebase details | Completed |
| Zoom out | Completed |
| Comprehension | Completed |
| Implementation readiness | Completed |
| Structural | Completed |
| Inventive catalyst | Completed |
