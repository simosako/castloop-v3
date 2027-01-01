import type {
  SpeakerSummary,
  SupportedLanguage,
  TranscriptDocument,
  TranscriptSegment,
} from "./types.js";
import { getModelSpec } from "./models.js";

export function formatTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const totalSec = Math.floor(clamped / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function speakerLabel(speakerId: number): string {
  return `SPEAKER_${String(speakerId).padStart(2, "0")}`;
}

export function computeSpeakerSummaries(
  segments: readonly TranscriptSegment[],
): SpeakerSummary[] {
  const map = new Map<string, SpeakerSummary>();
  for (const seg of segments) {
    if (!seg.speaker) continue;
    const existing = map.get(seg.speaker);
    const dur = Math.max(0, seg.end_ms - seg.start_ms);
    if (existing) {
      existing.segment_count += 1;
      existing.duration_ms += dur;
    } else {
      map.set(seg.speaker, {
        id: seg.speaker,
        segment_count: 1,
        duration_ms: dur,
      });
    }
  }
  return [...map.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function buildTranscriptDocument(input: {
  audioFilename: string;
  audioDurationMs: number;
  audioSha256: string;
  language: SupportedLanguage;
  speakersRequested: number | null;
  diarizationEnabled: boolean;
  segments: TranscriptSegment[];
  generatedAt?: string;
}): TranscriptDocument {
  const sorted = [...input.segments].sort((a, b) => a.start_ms - b.start_ms || a.end_ms - b.end_ms);
  return {
    version: 1,
    engine: "sherpa-onnx-sense-voice",
    models: {
      asr: getModelSpec("asr").name,
      segmentation: input.diarizationEnabled ? getModelSpec("segmentation").name : null,
      embedding: input.diarizationEnabled ? getModelSpec("embedding").name : null,
    },
    audio: {
      filename: input.audioFilename,
      duration_ms: Math.round(input.audioDurationMs),
      sha256: input.audioSha256,
    },
    options: {
      language: input.language,
      speakers_requested: input.speakersRequested,
      diarization_enabled: input.diarizationEnabled,
    },
    speakers: computeSpeakerSummaries(sorted),
    segments: sorted,
    generated_at: input.generatedAt ?? new Date().toISOString(),
  };
}

export function renderTranscriptMarkdown(doc: TranscriptDocument): string {
  const lines: string[] = [
    `# Transcript (unproofread): ${doc.audio.filename}`,
    "",
    "> Unproofread machine-generated draft material for titles, summaries, show notes, and chapters.",
    "> Speaker labels (`SPEAKER_XX`) are anonymous clusters and are not mapped to real names.",
    "",
    "## Metadata",
    "",
    `- Engine: \`${doc.engine}\``,
    `- ASR model: \`${doc.models.asr}\``,
    `- Diarization: ${doc.options.diarization_enabled ? `enabled (${doc.models.segmentation}, ${doc.models.embedding})` : "disabled"}`,
    `- Language: \`${doc.options.language}\``,
    `- Duration: ${formatTimestamp(doc.audio.duration_ms)} (${doc.audio.duration_ms} ms)`,
    `- Audio SHA-256: \`${doc.audio.sha256}\``,
    `- Speakers detected: ${doc.options.diarization_enabled ? doc.speakers.length : "n/a"}`,
    `- Segments: ${doc.segments.length}`,
    `- Generated at: ${doc.generated_at}`,
    "",
  ];

  if (doc.speakers.length > 0) {
    lines.push("## Speakers", "");
    for (const sp of doc.speakers) {
      lines.push(
        `- \`${sp.id}\`: ${sp.segment_count} segments, ${formatTimestamp(sp.duration_ms)}`,
      );
    }
    lines.push("");
  }

  lines.push("## Segments", "");
  if (doc.segments.length === 0) {
    lines.push("_No speech segments recognized._", "");
  } else {
    for (const seg of doc.segments) {
      const range = `[${formatTimestamp(seg.start_ms)} - ${formatTimestamp(seg.end_ms)}]`;
      const heading = seg.speaker ? `### ${range} ${seg.speaker}` : `### ${range}`;
      lines.push(heading);
      lines.push("");
      lines.push(seg.text);
      lines.push("");
    }
  }

  return lines.join("\n");
}
