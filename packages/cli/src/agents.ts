import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export const workspaceGuide = `# PodAerie administrator workspace

Install the CLI with \`npm install -g @podaerie/cli\`. When upgrading from the legacy package, first run \`npm uninstall -g podaerie\`.
Run \`podaerie --help\` here. In a configured workspace, use \`podaerie show list\` to inspect Shows without changing them.
Use the CLI for changes. Do not edit \`.podaerie/\` internals.

- Check \`production/<show-id>/GUIDE.md\` before editorial work when present; use \`podaerie-editorial\` to create or update it.
- Keep per-Episode drafts and optional transcripts under \`production/<show-id>/episodes/<episode-key>/\`; use \`podaerie-produce\` for BYO or consented local transcription and Episode drafting.
- Preview changes with \`--dry-run\` where supported.
- Obtain explicit administrator approval before publishing, scheduling or deleting content.
- Keep credentials out of chat, logs and version control.

## Optional skills

The administrator can install skills separately with \`npx skills add simosako/podaerie\`.

- \`podaerie-setup\` for Cloudflare deployment and Worker updates
- \`podaerie-onboarding\` for the first Show and Episode
- \`podaerie-migrate\` for RSS import and host transfer
- \`podaerie\` for routine operations, schedules and recovery
- \`podaerie-editorial\` for Show editorial guidance (\`production/<show-id>/GUIDE.md\`)
- \`podaerie-produce\` for Episode production drafts and optional local transcription (\`production/<show-id>/episodes/<episode-key>/\`)
`;

export async function writeWorkspaceGuide(workspace: string, warn: (message: string) => void = console.error): Promise<void> {
  try {
    await writeFile(join(workspace, "AGENTS.md"), workspaceGuide, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
    warn("Warning: Could not create AGENTS.md. Copy the example from the PodAerie getting-started guide.");
  }
}
