# agent-skills Specification Delta

## MODIFIED Requirements

### Requirement: Setup skill workflow and confirmation gates
`skills/castloop-setup/SKILL.md` SHALL guide agents through `workers.dev` and `--custom-domain <host>` setup (create and `--update`) using the globally installed `castloop` npm package and `cf` CLI (`castloop setup`), including prerequisite checks, required permissions, `--dry-run` previews, secret hygiene, deployment verification, and Show migration handoff, gating mutations and migration on user approval.

#### Scenario: Agent performs guided setup with confirmation before cloud mutations
- **WHEN** an agent follows `castloop-setup` to deploy a new Castloop installation
- **THEN** it verifies Node.js, globally installed `cf`, and globally installed `castloop` (without requiring `git clone` or `bun`), runs `--dry-run` checks first, summarizes the planned Cloudflare resources and free-tier considerations, obtains explicit user approval before executing `castloop setup` or `castloop setup --update`, and reports the management URL, delivery base URL, and configured profile without displaying any secret values

#### Scenario: Agent guides automated custom-domain setup and Show migration handoff
- **WHEN** an agent follows `castloop-setup` to configure a custom delivery domain for a new or existing installation
- **THEN** it explains the required Cloudflare permissions up front, previews the custom-domain plan with `--dry-run`, obtains explicit user approval before executing `castloop setup [--update] --custom-domain <host>`, keeps `ZONE_PURGE_TOKEN` out of chat and local files, confirms at least one Episode is published before migrating a Show, and gates `castloop delivery migrate --to https://<host>` followed by `castloop check --delivery` on user approval
