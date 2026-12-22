import { expect, test } from "bun:test";
import { audioTypes, audioFilename, audioMimeForFilename, publicAudioKey, publicAudioMime } from "../src";

test("public audio keys use exact names and never match private paths", () => {
  for (const mime of audioTypes) {
    const name = audioFilename(mime);
    expect(audioMimeForFilename(name)).toBe(mime);
    const key = publicAudioKey("s-01234567", "e-01234567", mime);
    expect(publicAudioMime(key)).toBe(mime);
    for (const invalid of ["/" + key, key + ".bak", key.replace(name, "_versions/id/" + name),
      key.replace("audio.", "Audio."), key.replace("e-", "s-"), key.replace(name, "audio.flac")])
      expect(publicAudioMime(invalid)).toBeUndefined();
  }
});
