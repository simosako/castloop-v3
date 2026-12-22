import { episodeIdPattern, showIdPattern } from "./identity";

export const audioTypes = ["audio/mpeg", "audio/mp4", "audio/aac"] as const;
export type AudioMime = typeof audioTypes[number];
export const audioFormats = {
  "audio/mpeg": { codec: "mp3", container: "mp3", extension: "mp3" },
  "audio/mp4": { codec: "aac", container: "mp4", extension: "m4a" },
  "audio/aac": { codec: "aac", container: "adts", extension: "aac" },
} as const satisfies Record<AudioMime, { codec: string; container: string; extension: string }>;

export function isAudioMime(value: unknown): value is AudioMime {
  return typeof value === "string" && Object.hasOwn(audioFormats, value);
}

export function audioFilename(mime: AudioMime): string {
  return "audio." + audioFormats[mime].extension;
}

export function audioMimeForFilename(filename: string): AudioMime | undefined {
  return audioTypes.find(type => audioFilename(type) === filename);
}

/** R2 object keys have no leading slash. Never match private version paths. */
export function publicAudioKey(show: string, episode: string, mime: AudioMime): string {
  if (!showIdPattern.test(show) || !episodeIdPattern.test(episode)) throw Error("Invalid audio identity");
  return show + "/" + episode + "/" + audioFilename(mime);
}

export function publicAudioMime(key: string): AudioMime | undefined {
  const parts = key.split("/");
  if (parts.length !== 3 || !showIdPattern.test(parts[0]) || !episodeIdPattern.test(parts[1])) return;
  return audioMimeForFilename(parts[2]);
}
