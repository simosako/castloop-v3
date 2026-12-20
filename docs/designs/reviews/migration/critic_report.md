# Feature critique

[Migration design](../../migration.md) at 06eb4c5, lines 1–157. All three reviewers read the 13 sources. Design and structure used the feature specification standard. The assessments below retain the feature-only ratings. The consolidated report checks them against the implementation plan.

## Design

- D1 Blocker, lines 52–56 and 89. A feed controls remote URLs and XML. Restrict every hop to public HTTP(S), bound XML and downloads, disable external entities and generate safe local paths to protect the administrator’s machine.
- D2 Major, lines 60–75. A local edit can enable the Show, or ordinary creation defaults can disable Episodes. Reject an enabled Show before upload and verify the expected Episode flags and readiness.
- D3 Major, lines 71–73. Repeating the existing audio command’s snapshot and check per item causes quadratic work. Share the transfer logic, advance revisions sequentially and verify once at the end. Measure initial publication.
- D4 Major, lines 113–129. An alarm may already have started publication. Check active and unresolved delivery and pending domain changes when freezing the Show.
- D5 Major, lines 113–129. Forwarding to an alias of the current Show can loop. Check the full chain including workers.dev and verify the destination after activation.

## Structure

- S1 Nit, line 35. Add a blank line before Shared delivery goals.

## Style

- T1 Nit, lines 17 and 27. Retries still hash and check files. Promise only that verified files skip transfer.
- T2 Nit, line 37. Define the cost baseline for equal traffic and media volumes.
- T3 Nit, line 109. Name `castloop recover <show>` to distinguish it from retrying an import or redirect.
