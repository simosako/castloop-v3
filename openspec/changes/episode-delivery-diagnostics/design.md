# Design

## Context

The existing operations.ts probe checks the first advertised audio. Management detail supplies the GUID, including imported identities. Check supplies validated delivery paths.

## Goals / Non-Goals

Support targeted investigation with one command. Exclude repairs, whole-catalog scans of media and protocol changes.

## Decisions

Resolve the selector before remote calls. Reuse Show resolution, detail and paged check. Derive the expected public URLs from the validated origin and exact Show and Episode paths. Fetch bounded RSS with deadlines, reuse domain feed inspection and match the GUID and enclosure on the same item. Probe only the expected URL, reject redirects on targeted public reads and cancel range bodies promptly. This avoids trusting arbitrary RSS destinations.

Keep stage results in the existing check envelope even on failure. Use safe codes and next checks without raw XML, headers or tokens. Preserve other check failures and exit semantics.

## Risks / Trade-offs

Publication races or cached feeds may give temporary mismatches. Suggest a later recheck. Verify native audio extensions, imported GUIDs, custom origins and non-first targets. Document that a range probe cannot establish full playback.
