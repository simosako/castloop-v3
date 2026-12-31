# Design

## Context

The init command in packages/cli/src/main.ts calls initWorkspace, which import also uses. Setup in packages/cli/src/setup/index.ts has a separate create path that persists configuration, the installation manifest and credentials. The repository AGENTS.md contains contributor instructions.

## Goals / Non-Goals

**Goals**

Keep the administrator guide consistent across both commands and usable from the installed npm package offline.

**Non-Goals**

Automatic upgrades of existing guides, agent-specific configuration, CLI enforcement of approval prompts and changes to skills distribution are outside this change.

## Decisions

- Embed one short English Markdown string in a shared CLI module. This avoids runtime asset lookup, repository dependencies and accidental interpolation of secrets. Include `podaerie show list` for discovery and keep detailed procedures in the skills.
- Invoke the helper from the explicit init handler after initialization and from successful create-mode setup after required local writes. Pass the resolved workspace directory. Keeping the call outside initWorkspace avoids changing import behavior.
- Use exclusive creation with Node's `wx` flag. Treat EEXIST as a skip, including dangling links. A separate existence check would allow another writer to create instructions in between.
- For other failures, emit a short sanitized stderr warning directing users to the documented manual example. Failing the command could prompt a repeat deployment after resources already exist.

## Risks / Trade-offs

- Static instructions can age. Test skill names and CLI examples and keep the file administrator-owned after creation.
- Some agents ignore AGENTS.md. Document manual skill selection and provide a copyable example in both getting-started guides for existing workspaces.

## Migration Plan

Ship with the CLI. Existing workspaces need no migration. Administrators can copy the documented example without reinitializing. Downgrading leaves any created guide under administrator control.
