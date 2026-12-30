import { createHash } from "node:crypto";
import { createReadStream, openAsBlob } from "node:fs";
import { open, readFile, stat } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { parseStream, parseBlob } from "music-metadata";
import { imageSize } from "image-size";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import type { AudioMime } from "@podaerie/domain";
import { UsageError } from "./errors";

const MAX_AUDIO_BYTES = 1024 * 1024 * 1024;
const MAX_COVER_BYTES = 20 * 1024 * 1024;

export function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@+-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function suggestedOutput(inputPath: string, suffix: string, extension: string): string {
  const dir = dirname(inputPath);
  const ext = extname(inputPath);
  const stem = basename(inputPath, ext) || "output";
  const filename = `${stem}-${suffix}.${extension}`;
  return dir === "." ? filename : join(dir, filename);
}

function withAudioHint(message: string, displayPath: string, reason: "video" | "format" | "corrupt" | "size"): UsageError {
  const input = shellQuote(displayPath);
  const output = shellQuote(suggestedOutput(displayPath, "podaerie", "m4a"));
  const command = reason === "video"
    ? `ffmpeg -i ${input} -vn -c:a aac -b:a 128k -movflags +faststart ${output}`
    : reason === "size"
      ? `ffmpeg -i ${input} -vn -c:a aac -b:a 96k -movflags +faststart ${output}`
      : reason === "corrupt"
        ? `ffmpeg -i ${input} -vn -c:a aac -b:a 128k -movflags +faststart ${output}`
        : `ffmpeg -i ${input} -c:a aac -b:a 128k -movflags +faststart ${output}`;
  return new UsageError(`${message}\nHint: convert with:\n  ${command}`);
}

function withCoverHint(message: string, displayPath: string, reason: "dimensions" | "alpha" | "colorspace" | "size" | "decode"): UsageError {
  const input = shellQuote(displayPath);
  const output = reason === "alpha"
    ? shellQuote(suggestedOutput(displayPath, "podaerie", "png"))
    : shellQuote(suggestedOutput(displayPath, "podaerie", "jpg"));
  const command = reason === "alpha"
    ? `magick ${input} -background white -alpha remove -alpha off -colorspace sRGB -type TrueColor ${output}`
    : reason === "colorspace"
      ? `magick ${input} -colorspace sRGB -type TrueColor ${output}`
      : reason === "size"
        ? `magick ${input} -background white -alpha remove -alpha off -colorspace sRGB -resize '3000x3000>' -quality 85 ${output}`
        : `magick ${input} -background white -alpha remove -alpha off -colorspace sRGB -resize 1400x1400^ -gravity center -extent 1400x1400 ${output}`;
  return new UsageError(`${message}\nHint: convert with:\n  ${command}`);
}

/** Check an authoritative Xing/Info byte count when present in the first frame. */
async function checkDeclaredMpegSize(path: string, fileSize: number, displayPath: string): Promise<void> {
  const file = await open(path, "r");
  try {
    const header = Buffer.alloc(10);
    if ((await file.read(header, 0, header.length, 0)).bytesRead !== header.length) return;
    let start = 0;
    if (header.toString("ascii", 0, 3) === "ID3") {
      if (header.subarray(6, 10).some(byte => byte & 0x80)) return;
      start = 10 + ((header[6]! << 21) | (header[7]! << 14) | (header[8]! << 7) | header[9]!);
      if (header[3] === 4 && (header[5]! & 0x10)) start += 10;
    }
    if (start >= fileSize) return;
    const first = Buffer.alloc(64);
    const read = (await file.read(first, 0, first.length, start)).bytesRead;
    if (read < 4 || first[0] !== 0xff || (first[1]! & 0xe0) !== 0xe0) return;
    const version = (first[1]! >> 3) & 3, layer = (first[1]! >> 1) & 3;
    const bitrate = first[2]! >> 4, sampleRate = (first[2]! >> 2) & 3;
    if (version === 1 || layer !== 1 || bitrate === 0 || bitrate === 15 || sampleRate === 3) return;
    const mono = (first[3]! >> 6) === 3;
    const sideInfo = version === 3 ? (mono ? 17 : 32) : (mono ? 9 : 17);
    const offset = 4 + sideInfo;
    if (read < offset + 8 || !["Xing", "Info"].includes(first.toString("ascii", offset, offset + 4))) return;
    const flags = first.readUInt32BE(offset + 4);
    if (!(flags & 2)) return;
    const sizeOffset = offset + 8 + ((flags & 1) ? 4 : 0);
    if (read < sizeOffset + 4) return;
    const rates = [44100, 48000, 32000];
    const sampleHz = rates[sampleRate]! / (version === 3 ? 1 : version === 2 ? 2 : 4);
    const bitrates = version === 3 ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
    const frameSize = Math.floor((version === 3 ? 144000 : 72000) * bitrates[bitrate]! / sampleHz) + ((first[2]! >> 1) & 1);
    if (sizeOffset + 4 > frameSize) return;
    const declaredSize = first.readUInt32BE(sizeOffset);
    // ID3v1 is a fixed 128-byte trailer, not part of Xing's MPEG byte count.
    // Counting it as audio can hide a shorter-than-declared final frame.
    let audioEnd = fileSize;
    if (fileSize - start >= 128) {
      const marker = Buffer.alloc(3);
      if ((await file.read(marker, 0, marker.length, fileSize - 128)).bytesRead === 3 && marker.equals(Buffer.from("TAG"))) audioEnd -= 128;
    }
    if (declaredSize > audioEnd - start) throw withAudioHint("MP3 is truncated: its declared audio data exceeds the file size", displayPath, "corrupt");
    const declaredFrames = flags & 1 ? first.readUInt32BE(offset + 8) : 0;
    if (declaredFrames >= 4 && declaredSize > frameSize) {
      // The metadata reader normally stops after the Xing header and cannot see damaged
      // later frame headers. Scan only the declared MPEG bytes after that frame,
      // keeping trailing ID3 or other tags out of the frame count.
      const source = createReadStream(path, { start: start + frameSize, end: start + declaredSize - 1 });
      try {
        const scanned = await parseStream(source, { mimeType: "audio/mpeg", size: declaredSize - frameSize }, { duration: true, skipCovers: true });
        const samples = scanned.format.numberOfSamples;
        const samplesPerFrame = version === 3 ? 1152 : 576;
        if (scanned.format.container === "MPEG" && /^MPEG .* Layer 3$/.test(scanned.format.codec ?? "") && scanned.format.sampleRate === sampleHz &&
            Number.isSafeInteger(samples) && samples! < declaredFrames * samplesPerFrame) {
          throw withAudioHint("Invalid MP3: fewer MPEG audio frames were found than declared in its Xing/Info header", displayPath, "corrupt");
        }
      } finally { source.destroy(); }
    }
  } finally { await file.close(); }
}

// A fast-start MP4 can retain duration metadata even after losing media bytes.
async function checkMp4Size(path: string, size: number, displayPath: string) {
  const file = await open(path, "r");
  const header = Buffer.alloc(16);
  let media = false;
  try {
    for (let i = 0; i < size;) {
      const { bytesRead } = await file.read(header, 0, 16, i);
      const n = header.readUInt32BE();
      const length = n === 1 ? Number(header.readBigUInt64BE(8)) : n || size - i;
      const min = n === 1 ? 16 : 8;
      if (bytesRead < min || length < min || i + length > size) throw withAudioHint("Truncated MP4 box", displayPath, "corrupt");
      if (header.toString("ascii", 4, 8) === "mdat" && length > min) media = true;
      i += length;
    }
    if (!media) throw withAudioHint("Missing MP4 media data", displayPath, "corrupt");
  } finally { await file.close(); }
}

/** Inspect metadata and hash a local file; upload must verify the same digest again. */
export async function inspectAudio(path: string, displayPath = path): Promise<{ mime: AudioMime; size: number; duration_ms: number; sha256: string }> {
  const before = await stat(path);
  if (!before.isFile() || before.size <= 0) throw new UsageError("Audio must be a nonempty file no larger than 1 GiB");
  if (before.size > MAX_AUDIO_BYTES) throw withAudioHint("Audio must be a nonempty file no larger than 1 GiB", displayPath, "size");
  let format: Awaited<ReturnType<typeof parseBlob>>["format"];
  let warnings: Awaited<ReturnType<typeof parseBlob>>["quality"]["warnings"];
  // Omit the filename so the reader probes the bytes even for a misleading suffix.
  try {
    const metadata = await parseBlob(await openAsBlob(path, { type: "application/octet-stream" }), { duration: true, skipCovers: true });
    format = metadata.format;
    warnings = metadata.quality.warnings;
  }
  catch (error) {
    if (error && typeof error === "object" && "syscall" in error) throw error;
    throw withAudioHint(`Invalid audio: ${error instanceof Error ? error.message : String(error)}`, displayPath, "corrupt");
  }
  const tracks = format.trackInfo;
  let mime: AudioMime;
  if (!format.hasAudio || format.hasVideo) throw withAudioHint("Expected audio without video", displayPath, "video");
  if (format.container === "MPEG" && /^MPEG .* Layer 3$/.test(format.codec ?? "")) mime = "audio/mpeg";
  else if (format.container?.startsWith("ADTS/") && format.codec === "AAC") mime = "audio/aac";
  else if (tracks.length && tracks.every(t => t.codecId === "mp4a" && t.codecName === "MPEG-4/AAC" && t.audio)) mime = "audio/mp4";
  else throw withAudioHint("Expected MP3 or AAC in MP4 or ADTS", displayPath, "format");

  // music-metadata can recover a partial duration after an invalid MPEG frame.
  // Do not ignore this specific audio-header error; unrelated tag warnings may
  // still describe playable audio and must not be treated as frame corruption.
  if (warnings.some(warning => warning.message === "Parse error: Cannot determine bit-rate" || /^Frame \d+corrupt: negative frameDataLeft$/.test(warning.message))) {
    throw withAudioHint("Invalid MP3: an invalid or unsupported MPEG audio frame was detected", displayPath, "corrupt");
  }
  if (mime === "audio/mpeg") await checkDeclaredMpegSize(path, before.size, displayPath);
  if (mime === "audio/mp4") await checkMp4Size(path, before.size, displayPath);
  const duration_ms = Math.round((format.duration ?? 0) * 1000);
  if (!Number.isSafeInteger(duration_ms) || duration_ms <= 0) throw withAudioHint("Audio duration is missing or invalid", displayPath, "corrupt");
  const hash = createHash("sha256");
  let remaining = 0;
  let header = Buffer.alloc(0);
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
    if (mime !== "audio/aac") continue;
    const data = header.length ? Buffer.concat([header, chunk]) : chunk;
    let i = remaining;
    while (i + 7 <= data.length) {
      const length = ((data[i+3] & 3) << 11) | (data[i+4] << 3) | (data[i+5] >> 5);
      if (data[i] !== 255 || (data[i+1] & 0xf6) !== 0xf0 || length < 7) throw withAudioHint("Invalid ADTS frame", displayPath, "corrupt");
      i += length;
    }
    header = data.subarray(i);
    remaining = Math.max(0, i - data.length);
  }
  if (remaining || header.length) throw withAudioHint("Truncated ADTS frame", displayPath, "corrupt");
  const after = await stat(path);
  if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
    throw new Error("Audio file changed during inspection; try again");
  }
  return { mime, size: before.size, duration_ms, sha256: hash.digest("hex") };
}

function jpegComponents(bytes: Buffer): number {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error("Invalid JPEG header");
  let pos = 2;
  while (pos + 3 < bytes.length) {
    if (bytes[pos++] !== 0xff) throw new Error("Invalid JPEG marker");
    while (bytes[pos] === 0xff) pos++;
    const marker = bytes[pos++]!;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (pos + 2 > bytes.length) break;
    const length = bytes.readUInt16BE(pos);
    if (length < 2 || pos + length > bytes.length) throw new Error("Invalid JPEG segment");
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      if (length < 8) throw new Error("Invalid JPEG frame");
      return bytes[pos + 7]!;
    }
    pos += length;
  }
  throw new Error("JPEG frame not found");
}

export async function inspectCover(path: string, displayPath = path): Promise<{ mime: "image/jpeg" | "image/png"; width: number; height: number; color: "rgb"; alpha: false; size: number; sha256: string }> {
  const before = await stat(path);
  if (!before.isFile() || before.size <= 0) throw new UsageError("Cover must be a nonempty file no larger than 20 MiB");
  if (before.size > MAX_COVER_BYTES) throw withCoverHint("Cover must be a nonempty file no larger than 20 MiB", displayPath, "size");
  const bytes = await readFile(path);
  const after = await stat(path);
  if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || bytes.length !== before.size) {
    throw new Error("Cover changed during inspection; try again");
  }
  let dimensions: ReturnType<typeof imageSize>;
  try { dimensions = imageSize(bytes); }
  catch (error) { throw withCoverHint(`Invalid cover image: ${error instanceof Error ? error.message : String(error)}`, displayPath, "decode"); }
  const { type, width, height } = dimensions;
  if ((type !== "jpg" && type !== "png") || width !== height || width < 1400 || width > 3000) {
    const detail = width && height ? ` (got ${type ?? "unknown"} ${width}x${height})` : "";
    throw withCoverHint(`Cover must be a square 1400–3000 pixel JPEG or PNG${detail}`, displayPath, "dimensions");
  }
  if (type === "jpg") {
    let components: number;
    try { components = jpegComponents(bytes); }
    catch (error) { throw withCoverHint(`Invalid cover image: ${error instanceof Error ? error.message : String(error)}`, displayPath, "decode"); }
    if (components !== 3) throw withCoverHint("Invalid cover image: JPEG must have three color components", displayPath, "colorspace");
    try { jpeg.decode(bytes, { maxMemoryUsageInMB: 256 }); }
    catch (error) { throw withCoverHint(`Invalid cover image: ${error instanceof Error ? error.message : String(error)}`, displayPath, "decode"); }
  } else {
    // PNG truecolor without an alpha channel. tRNS can add transparency to truecolor.
    if (bytes[25] !== 2) throw withCoverHint("Invalid cover image: PNG must use RGB without an alpha channel", displayPath, "alpha");
    let pos = 8;
    while (pos + 12 <= bytes.length) {
      const length = bytes.readUInt32BE(pos);
      if (pos + length + 12 > bytes.length) throw withCoverHint("Invalid cover image: Invalid PNG chunk", displayPath, "decode");
      if (bytes.toString("ascii", pos + 4, pos + 8) === "tRNS") throw withCoverHint("Invalid cover image: PNG transparency is unsupported", displayPath, "alpha");
      pos += length + 12;
    }
    try { PNG.sync.read(bytes, { checkCRC: true }); }
    catch (error) { throw withCoverHint(`Invalid cover image: ${error instanceof Error ? error.message : String(error)}`, displayPath, "decode"); }
  }
  return { mime: type === "jpg" ? "image/jpeg" : "image/png", width, height, color: "rgb", alpha: false, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}
