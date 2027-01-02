import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export const workspaceGitignore = `# PodAerie workspace .gitignore
# Recommended for a PRIVATE Git repository (.podaerie/config.toml and installation.json
# contain non-secret Cloudflare account/URL identifiers; drafts and transcripts may be unpublished).

# Machine-local PodAerie state, sync baseline, recovery journals, and import staging
.podaerie/state.json
.podaerie/pending/
.podaerie/abandoned/
.podaerie/reidentify.json
.podaerie/import/

# Defense-in-depth against accidentally placed credentials or secrets
# (PodAerie stores credentials outside the workspace in ~/.config/podaerie/credentials.toml)
credentials.toml
.env
.env.*
*.pem
*.key

# CLI backup and temporary files
*.bak
*.bak.*
*.tmp

# Local transcription temporary working directories (from --keep-temp)
podaerie-transcribe-*

# Large audio and artwork binaries (Cloudflare R2 stores published media; keep originals backed up separately)
*.mp3
*.m4a
*.wav
*.aac
*.ogg
*.opus
*.flac
*.aif
*.aiff
*.jpg
*.jpeg
*.png
*.webp
*.original

# Local ONNX model cache if placed inside the workspace
*.onnx
*.tar.bz2

# OS metadata
.DS_Store
Thumbs.db
`;

export async function writeWorkspaceGitignore(workspace: string, warn: (message: string) => void = console.error): Promise<void> {
  try {
    await writeFile(join(workspace, ".gitignore"), workspaceGitignore, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
    warn("Warning: Could not create .gitignore. Copy the example from the PodAerie getting-started guide.");
  }
}
