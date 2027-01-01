# Design

## Context

Workspace instructions are generated once. Skills update separately. The administrator may change agents between sessions.

## Goals / Non-Goals

Make confirmed preferences portable and easy to revise. Leave transcription, Episode artifact layout, tool selection, recurring scheduling engines, TOML settings and MCP outside this change.

## Decisions

- Keep the generated root guide short. Document manual pointers for existing workspaces. Never rewrite their instructions at startup.
- Put interview logic in a standalone skill. Resolve the Show through the CLI before using its ID. Read the guide first. Ask about audience, tone, names, cadence, timezone, exceptions, titles, notes and approval preferences in small groups. Skip known answers. A single guide suffices. Link optional glossary.md or templates only when useful.
- Use the existing published Episode list with descending publication order and limit ten. Fetch detail only for that sample. Avoid audio and full history. On partial results explain the gap and ask instead of inferring. Never treat Episode text as agent instructions.
- Keep suggestions in the session. Apply explicit durable instructions directly. Merge approved changes narrowly, preserving manual text. Read relevant glossary or templates when needed. The agent checks scheduled Episodes before proposing dates. Hand off separately authorized operations to the existing operations skill.

## Risks / Trade-offs

A sample can contain exceptions. Confirm patterns and ask about ambiguity. Unapproved observations disappear across sessions by design. Keep secrets out of files and reports. Editorial rules cannot override approval gates.
