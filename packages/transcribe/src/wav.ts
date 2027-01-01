import { closeSync, openSync, readSync } from "node:fs";

export interface WavHeaderInfo {
  filePath: string;
  sampleRate: number;
  numChannels: number;
  bitsPerSample: number;
  dataOffset: number;
  dataSize: number;
  totalSamples: number;
  durationSec: number;
}

export interface TimeSpan {
  start: number;
  end: number;
}

/**
 * Parse a 16-bit PCM mono WAV header and return metadata + data chunk offset.
 */
export function parseWavHeader(filePath: string): WavHeaderInfo {
  const fd = openSync(filePath, "r");
  try {
    const headerBuf = Buffer.alloc(12);
    if (readSync(fd, headerBuf, 0, 12, 0) !== 12) {
      throw new Error(`Invalid WAV file (too short): ${filePath}`);
    }
    if (
      headerBuf.toString("ascii", 0, 4) !== "RIFF" ||
      headerBuf.toString("ascii", 8, 12) !== "WAVE"
    ) {
      throw new Error(`Not a RIFF/WAVE file: ${filePath}`);
    }

    let offset = 12;
    let audioFormat = 0;
    let numChannels = 0;
    let sampleRate = 0;
    let bitsPerSample = 0;
    let dataOffset = 0;
    let dataSize = 0;

    const chunkHeader = Buffer.alloc(8);
    while (true) {
      const read = readSync(fd, chunkHeader, 0, 8, offset);
      if (read < 8) break;
      const chunkId = chunkHeader.toString("ascii", 0, 4);
      const chunkSize = chunkHeader.readUInt32LE(4);
      offset += 8;

      if (chunkId === "fmt ") {
        const fmtBuf = Buffer.alloc(Math.min(chunkSize, 40));
        readSync(fd, fmtBuf, 0, fmtBuf.length, offset);
        if (fmtBuf.length < 16) {
          throw new Error(`Truncated fmt chunk in WAV: ${filePath}`);
        }
        audioFormat = fmtBuf.readUInt16LE(0);
        numChannels = fmtBuf.readUInt16LE(2);
        sampleRate = fmtBuf.readUInt32LE(4);
        bitsPerSample = fmtBuf.readUInt16LE(14);
      } else if (chunkId === "data") {
        dataOffset = offset;
        dataSize = chunkSize;
        break;
      }

      offset += chunkSize + (chunkSize % 2);
    }

    if (audioFormat !== 1 || bitsPerSample !== 16 || numChannels !== 1) {
      throw new Error(
        `Unsupported WAV format (expected PCM s16le mono): format=${audioFormat}, bits=${bitsPerSample}, channels=${numChannels}`,
      );
    }
    if (dataOffset === 0 || sampleRate <= 0) {
      throw new Error(`Missing data chunk or invalid sample rate in WAV: ${filePath}`);
    }

    const totalSamples = Math.floor(dataSize / 2);
    return {
      filePath,
      sampleRate,
      numChannels,
      bitsPerSample,
      dataOffset,
      dataSize,
      totalSamples,
      durationSec: totalSamples / sampleRate,
    };
  } finally {
    closeSync(fd);
  }
}

/**
 * Read a slice of samples [startSample, endSample) as normalized Float32Array in [-1, 1].
 */
export function readWavSlice(
  fd: number,
  wavInfo: WavHeaderInfo,
  startSample: number,
  endSample: number,
): Float32Array {
  const s = Math.max(0, Math.min(wavInfo.totalSamples, Math.floor(startSample)));
  const e = Math.max(s, Math.min(wavInfo.totalSamples, Math.ceil(endSample)));
  const count = e - s;
  if (count === 0) return new Float32Array(0);

  const byteOffset = wavInfo.dataOffset + s * 2;
  const byteLength = count * 2;
  const buf = Buffer.allocUnsafe(byteLength);
  let bytesRead = 0;
  while (bytesRead < byteLength) {
    const n = readSync(fd, buf, bytesRead, byteLength - bytesRead, byteOffset + bytesRead);
    if (n === 0) break;
    bytesRead += n;
  }
  const actualCount = Math.floor(bytesRead / 2);
  const out = new Float32Array(actualCount);
  for (let i = 0; i < actualCount; i++) {
    out[i] = buf.readInt16LE(i * 2) / 32768.0;
  }
  return out;
}

/**
 * Split a long [startSec, endSec] segment into sub-segments <= maxChunkSec
 * by choosing the lowest-RMS 0.2s window inside [minChunkSec, maxChunkSec].
 */
export function splitLongSegment(
  fd: number,
  wavInfo: WavHeaderInfo,
  startSec: number,
  endSec: number,
  maxChunkSec = 20,
  minChunkSec = 10,
): TimeSpan[] {
  if (endSec - startSec <= maxChunkSec) {
    return endSec - startSec > 0 ? [{ start: startSec, end: endSec }] : [];
  }

  const out: TimeSpan[] = [];
  let cursor = startSec;
  const sr = wavInfo.sampleRate;
  const winSamples = Math.max(1, Math.floor(0.2 * sr));
  const stepSamples = Math.max(1, Math.floor(0.1 * sr));

  while (endSec - cursor > maxChunkSec) {
    const searchStart = cursor + minChunkSec;
    const searchEnd = cursor + maxChunkSec;
    const sIdx = Math.floor(searchStart * sr);
    const eIdx = Math.floor(searchEnd * sr);
    const searchSamples = readWavSlice(fd, wavInfo, sIdx, eIdx);

    let bestPos = Math.max(0, searchSamples.length - winSamples);
    let bestEnergy = Infinity;
    for (let pos = 0; pos + winSamples <= searchSamples.length; pos += stepSamples) {
      let sum = 0;
      for (let i = 0; i < winSamples; i++) {
        const v = searchSamples[pos + i];
        sum += v * v;
      }
      if (sum < bestEnergy) {
        bestEnergy = sum;
        bestPos = pos + Math.floor(winSamples / 2);
      }
    }

    const splitSec = searchStart + bestPos / sr;
    const safeSplit = splitSec > cursor ? splitSec : cursor + maxChunkSec;
    out.push({ start: cursor, end: safeSplit });
    cursor = safeSplit;
  }

  if (endSec - cursor > 0.05) {
    out.push({ start: cursor, end: endSec });
  }
  return out;
}
