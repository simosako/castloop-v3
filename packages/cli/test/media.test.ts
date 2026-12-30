import { expect, test } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import jpeg from "jpeg-js";
import { inspectAudio, inspectCover } from "../src/media";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));

test("audio inspection refuses empty and invalid files", async () => {
  const root = await mkdtemp(join(tmpdir(), "castloop-media-"));
  try {
    const empty = join(root, "empty.mp3");
    const fake = join(root, "fake.mp3");
    await writeFile(empty, "");
    await writeFile(fake, "not an MP3");
    await expect(inspectAudio(empty)).rejects.toThrow();
    await expect(inspectAudio(fake)).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("audio inspection rejects truncated streams with a declared Xing/Info size", async () => {
  const root = await mkdtemp(join(tmpdir(), "castloop-mp3-size-"));
  try {
    const original = await readFile(resolve(TEST_DIR, "fixture.mp3"));
    const valid = join(root, "valid.mp3");
    await writeFile(valid, original);
    expect((await inspectAudio(valid)).size).toBe(original.length);
    await writeFile(valid, Buffer.concat([original, Buffer.alloc(128)]));
    expect((await inspectAudio(valid)).size).toBe(original.length + 128);
    const audioOffset = 10 + ((original[6]! << 21) | (original[7]! << 14) | (original[8]! << 7) | original[9]!);
    await writeFile(valid, original.subarray(audioOffset));
    expect((await inspectAudio(valid)).size).toBe(original.length - audioOffset);
    const withoutTag = Buffer.from(original);
    withoutTag.write("NONE", withoutTag.indexOf("Info"), "ascii");
    await writeFile(valid, withoutTag);
    expect((await inspectAudio(valid)).size).toBe(original.length);
    const id3v1 = Buffer.alloc(128);
    id3v1.write("TAG");
    Buffer.from([0xff, 0xfb, 0x00, 0xc0]).copy(id3v1, 10); // False MPEG sync inside a valid trailing tag.
    await writeFile(valid, Buffer.concat([original, id3v1]));
    expect((await inspectAudio(valid)).size).toBe(original.length + id3v1.length);
    await writeFile(valid, Buffer.concat([original.subarray(0, original.length - 80), id3v1]));
    await expect(inspectAudio(valid)).rejects.toThrow("MP3 is truncated");
    const damagedWithXing = Buffer.from(original);
    damagedWithXing.fill(0, 645, 749); // Remove an entire middle frame but preserve Xing's original counts.
    await writeFile(valid, damagedWithXing);
    await expect(inspectAudio(valid)).rejects.toThrow("fewer MPEG audio frames");
    await writeFile(valid, Buffer.concat([withoutTag, id3v1]));
    expect((await inspectAudio(valid)).size).toBe(original.length + id3v1.length);
    const badFrame = Buffer.from(withoutTag);
    // Sixth MPEG frame in this fixed-bitrate fixture: change the bitrate index to zero.
    expect(badFrame.subarray(645, 648)).toEqual(Buffer.from([0xff, 0xfb, 0x10]));
    badFrame[647] = badFrame[647]! & 0x0f;
    await writeFile(valid, badFrame);
    await expect(inspectAudio(valid)).rejects.toThrow("invalid or unsupported MPEG audio frame");
    await writeFile(valid, original.subarray(0, 256));
    await expect(inspectAudio(valid)).rejects.toThrow("MP3 is truncated");
    const xing = Buffer.from(original);
    const tagOffset = xing.indexOf("Info");
    expect(tagOffset).toBeGreaterThan(0);
    xing.write("Xing", tagOffset, "ascii");
    await writeFile(valid, xing);
    expect((await inspectAudio(valid)).size).toBe(xing.length);
    await writeFile(valid, xing.subarray(0, 800));
    await expect(inspectAudio(valid)).rejects.toThrow("MP3 is truncated");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("cover inspection decodes RGB JPEG/PNG and rejects alpha", async () => {
  const root = await mkdtemp(join(tmpdir(), "castloop-cover-"));
  try {
    const image = new PNG({ width: 1400, height: 1400 });
    image.data.fill(255);
    const png = join(root, "cover.png");
    const alpha = join(root, "alpha.png");
    const jpg = join(root, "cover.jpg");
    await writeFile(png, PNG.sync.write(image, { colorType: 2 }));
    await writeFile(alpha, PNG.sync.write(image, { colorType: 6 }));
    await writeFile(jpg, jpeg.encode({ data: image.data, width: 1400, height: 1400 }, 75).data);
    expect((await inspectCover(png)).mime).toBe("image/png");
    expect((await inspectCover(jpg)).mime).toBe("image/jpeg");
    await expect(inspectCover(alpha)).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});

// One second of synthesized sine, ffmpeg -f lavfi -i sine=duration=1 -c:a aac -b:a 32k fixture.{m4a,aac}
test("detects original AAC formats despite misleading filenames and rejects truncated files", async () => {
  const root = await mkdtemp(join(tmpdir(), "castloop-aac-"));
  try {
    for (const [suffix, mime] of [["m4a", "audio/mp4"], ["aac", "audio/aac"]] as const) {
      const bytes = await readFile(join(TEST_DIR, "fixture." + suffix));
      const path = join(root, "wrong.mp3");
      await writeFile(path, bytes);
      const result = await inspectAudio(path);
      expect(result.mime).toBe(mime);
      expect(result.duration_ms).toBeGreaterThanOrEqual(990);
      expect(result.duration_ms).toBeLessThan(1100);
      await writeFile(path, bytes.subarray(0, -1));
      await expect(inspectAudio(path)).rejects.toThrow();
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("media validation errors include shell-safe copy-pasteable ffmpeg and magick hints", async () => {
  const root = await mkdtemp(join(tmpdir(), "castloop-media-hints-"));
  try {
    // Fake WAV file with spaces and quotes in path
    const wavPath = join(root, "my 'episode' 01.wav");
    const wav = Buffer.alloc(44);
    wav.write("RIFF", 0, "ascii");
    wav.writeUInt32LE(36, 4);
    wav.write("WAVEfmt ", 8, "ascii");
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); // PCM
    wav.writeUInt16LE(1, 22); // mono
    wav.writeUInt32LE(44100, 24);
    wav.writeUInt32LE(88200, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36, "ascii");
    wav.writeUInt32LE(0, 40);
    await writeFile(wavPath, wav);
    await expect(inspectAudio(wavPath)).rejects.toThrow(/Expected MP3 or AAC in MP4 or ADTS[\s\S]*ffmpeg -i '.*my '\\''episode'\\'' 01\.wav'[\s\S]*-c:a aac/);

    // Display path override (as used by import for *.original)
    await expect(inspectAudio(wavPath, "s-01234567/e-01234567/audio.original")).rejects.toThrow(
      /ffmpeg -i s-01234567\/e-01234567\/audio\.original[\s\S]*s-01234567\/e-01234567\/audio-castloop\.m4a/,
    );

    // Empty audio should NOT emit a misleading ffmpeg conversion hint
    const empty = join(root, "empty.mp3");
    await writeFile(empty, "");
    try {
      await inspectAudio(empty);
      throw new Error("Expected empty audio to fail");
    } catch (error) {
      expect(String(error)).toContain("nonempty file");
      expect(String(error)).not.toContain("ffmpeg");
    }

    // PNG with alpha channel -> magick -alpha remove -alpha off hint
    const alphaPng = new PNG({ width: 1400, height: 1400 });
    alphaPng.data.fill(255);
    const alphaPath = join(root, "my cover.png");
    await writeFile(alphaPath, PNG.sync.write(alphaPng, { colorType: 6 }));
    await expect(inspectCover(alphaPath)).rejects.toThrow(/PNG must use RGB without an alpha channel[\s\S]*magick '.*my cover\.png' -background white -alpha remove -alpha off/);

    // Non-square / small PNG -> magick resize + extent hint with displayPath override
    const smallPng = new PNG({ width: 800, height: 600 });
    smallPng.data.fill(255);
    const smallPath = join(root, "small.png");
    await writeFile(smallPath, PNG.sync.write(smallPng, { colorType: 2 }));
    await expect(inspectCover(smallPath, "s-01234567/cover.original")).rejects.toThrow(
      /Cover must be a square 1400–3000 pixel JPEG or PNG \(got png 800x600\)[\s\S]*magick s-01234567\/cover\.original[\s\S]*-resize 1400x1400\^ -gravity center -extent 1400x1400 s-01234567\/cover-castloop\.jpg/,
    );
  } finally { await rm(root, { recursive: true, force: true }); }
});
