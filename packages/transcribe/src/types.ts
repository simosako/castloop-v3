export type SupportedLanguage = "ja" | "en" | "zh" | "ko" | "yue" | "auto";

export const SUPPORTED_LANGUAGES: readonly SupportedLanguage[] = [
  "ja",
  "en",
  "zh",
  "ko",
  "yue",
  "auto",
];

export type ModelId = "segmentation" | "embedding" | "asr";

export interface ModelSpec {
  id: ModelId;
  name: string;
  archiveName: string;
  archiveType: "tar.bz2" | "raw";
  url: string;
  sha256: string;
  archiveSizeBytes: number;
  requiredFiles: readonly string[];
  modelFiles: {
    model: string;
    tokens?: string;
  };
  license: string;
  licenseUrl: string;
  purpose: "diarization" | "asr";
  attribution: string;
}

export interface ModelStatusEntry {
  id: ModelId;
  name: string;
  purpose: "diarization" | "asr";
  cached: boolean;
  required: boolean;
  archive_size_bytes: number;
  sha256: string;
  url: string;
  license: string;
  license_url: string;
  missing_files: string[];
  resolved_files: Record<string, string>;
}

export interface ModelsStatusReport {
  cache_dir: string;
  all_cached: boolean;
  notices_present: boolean;
  notices_path: string;
  total_download_bytes: number;
  models: ModelStatusEntry[];
}

export interface DiarizationSegment {
  start: number;
  end: number;
  speaker: number;
}

export interface DiarizationOutput {
  meta: {
    sherpaOnnxVersion: string;
    onnxruntimeVersion: string;
    nodeVersion: string;
    durationSec: number;
    numClusters: number;
    threshold: number;
    minDurationOn: number;
    minDurationOff: number;
    numThreads: number;
    initSec: number;
    processSec: number;
    totalSec: number;
    segmentCount: number;
    rssBytes: number;
    vmHwmKb: number | null;
  };
  segments: DiarizationSegment[];
}

export interface TranscriptSegment {
  start_ms: number;
  end_ms: number;
  speaker: string | null;
  text: string;
}

export interface SpeakerSummary {
  id: string;
  segment_count: number;
  duration_ms: number;
}

export interface TranscriptDocument {
  version: 1;
  engine: "sherpa-onnx-sense-voice";
  models: {
    asr: string;
    segmentation: string | null;
    embedding: string | null;
  };
  audio: {
    filename: string;
    duration_ms: number;
    sha256: string;
  };
  options: {
    language: SupportedLanguage;
    speakers_requested: number | null;
    diarization_enabled: boolean;
  };
  speakers: SpeakerSummary[];
  segments: TranscriptSegment[];
  generated_at: string;
}

export interface TranscribeStageOutput {
  meta: {
    sherpaOnnxVersion: string;
    onnxruntimeVersion: string;
    nodeVersion: string;
    language: SupportedLanguage;
    numThreads: number;
    diarizationEnabled: boolean;
    durationSec: number;
    processedAudioSec: number;
    chunkCount: number;
    itemCount: number;
    emptyChunkCount: number;
    initSec: number;
    decodeSec: number;
    totalSec: number;
    rssBytes: number;
    vmHwmKb: number | null;
  };
  segments: TranscriptSegment[];
}

export class CliExitError extends Error {
  readonly exitCode: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    exitCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "CliExitError";
    this.exitCode = exitCode;
    this.code = code;
    this.details = details;
  }
}
