# agent-skills Specification Delta

## ADDED Requirements

### Requirement: Guided upgrade checks and confirmation-gated Worker updates in skills
`skills/podaerie-setup/SKILL.md` and `skills/podaerie/SKILL.md` SHALL direct agents to inspect version parity and available updates with read-only `podaerie upgrade --check --json` (and notice `podaerie doctor` Worker-version warnings), instruct the user to run manual `npm install -g` / `npx skills update` commands with explicit approval, and gate Worker updates via `podaerie upgrade --dry-run` / `podaerie upgrade` (or `podaerie setup --update`) on explicit user confirmation.

#### Scenario: Setup skill guides upgrade check before updating Workers
- **WHEN** an agent uses `podaerie-setup` to update an existing PodAerie installation
- **THEN** it checks pending operations and version status via `podaerie upgrade --check --json`, asks for approval before any `npm install -g` or `npx skills update`, previews Worker changes with `--dry-run`, and waits for explicit user approval before running `podaerie upgrade` or `podaerie setup --update`

#### Scenario: Operations skill surfaces doctor drift warnings cleanly
- **WHEN** `podaerie doctor` reports a Worker or CLI version warning during day-2 operations
- **THEN** `skills/podaerie/SKILL.md` instructs the agent to run `podaerie upgrade --check` and hand off Cloudflare Worker updates to `podaerie-setup` without auto-installing global npm packages
