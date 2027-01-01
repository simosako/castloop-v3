# Implementation readiness

OpenSpec apply reported ready, seven pending tasks and no missing artifacts.

- R1 Major, readiness and codebase reviews. In tasks.md 1.2 and 2.1, activate the workflow together with scoped staging and smoke checks. An intermediate release would reject the old staged name.
- R2 Major, readiness and codebase reviews. In tasks.md 1.2–2.3, identify affected paths and how mocked npm exercises actual publication logic with registry writes disabled. Check each package name and version independently and both partial release directions.
- R3 Major, codebase review. In tasks.md 1.2, distinguish missing versions from authentication and network failures. Assert ambiguous results prevent publication.
- R4 Nit, style review. Task 1.2 should assert only the missing version is published and the legacy package is never queried or published.
- R5 Nit, style review. Release follow-up should identify registration and publishing permissions for both packages.
