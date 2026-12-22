import { oversizedToml } from "./contracts";
import { parseToml, stringifyToml } from "./toml";
import { episodeSchema, showSchema, type Episode, type Show } from "./validation";

export type MetadataTarget = { show_id: string; episode_id?: string };

export async function sha256Text(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Reparse through the ordered strict schemas, including nested categories and admin. */
export function canonicalToml(record: Show | Episode): string {
  const fields = "show_id" in record ? episodeSchema.parse(record) : showSchema.parse(record);
  const toml = stringifyToml(fields);
  if (oversizedToml(toml)) throw new Error("Canonical TOML exceeds 256 KiB");
  return toml;
}

export function parseMetadata(source: string, target: MetadataTarget): Show | Episode {
  if (oversizedToml(source)) throw new Error("Submitted TOML exceeds 256 KiB");
  const fields = parseToml(source);
  if (target.episode_id === undefined) {
    const show = showSchema.parse(fields);
    if (show.id !== target.show_id) throw new Error("Show ID does not match the target");
    return show;
  }
  const episode = episodeSchema.parse(fields);
  if (episode.show_id !== target.show_id || episode.id !== target.episode_id)
    throw new Error("Episode identity does not match the target");
  return episode;
}
