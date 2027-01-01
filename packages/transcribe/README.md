# @podaerie/transcribe

Optional standalone CLI (`podaerie-transcribe`) for CPU-only local audio transcription and speaker diarization to support podcast drafting in PodAerie.

It is packaged separately from `@podaerie/cli` so core PodAerie users never download `sherpa-onnx-node` native binaries or speech models.

## Requirements

- Node.js `>=22.23.0`
- System-installed `ffmpeg` (not bundled; must be on `PATH`)
- `tar` and `bzip2` (for extracting pinned `.tar.bz2` model archives)
- No Python, `uv`, GPU, or Hugging Face account required

## Usage

Run on demand with `npx` (single binary `podaerie-transcribe` resolves automatically):

```sh
npx @podaerie/transcribe --help
npx @podaerie/transcribe models status --json
npx @podaerie/transcribe episode.mp3 --out-dir ./production/my-show/episodes/e-01234567 --speakers 2 --language ja
```

Or install globally:

```sh
npm install -g @podaerie/transcribe
podaerie-transcribe --version
```

### Model downloads and caching

ONNX model weights (~196 MB total download) are **not** bundled in the npm package.
Before downloading missing models, `podaerie-transcribe` prints sizes, official source URLs, cache location, and third-party license notices, and requires explicit confirmation (interactive prompt or `--accept-download`).

- Cache directory: `PODAERIE_TRANSCRIBE_CACHE_DIR`, otherwise `$XDG_CACHE_HOME/podaerie/transcribe/models/` or `~/.cache/podaerie/transcribe/models/`.
- Once cached, runs are fully offline with zero network requests.
- Use `--no-diarize` to skip speaker diarization models and run SenseVoice directly on audio chunks.

### Outputs

- `transcript.json` (version 1): audio metadata, engine/model IDs, speaker statistics, and timestamped segments.
- `transcript.md`: unproofread transcript formatted with timestamps and anonymous speaker IDs (`SPEAKER_00`, ...).
- Existing outputs are protected unless `--force` is passed.
- Temporary 16 kHz mono WAV files are removed on exit unless `--keep-temp` is passed.

### Scope

Output is intended as unproofread drafting material for Episode titles, summaries, show notes, and chapter suggestions. Full verbatim transcript publication is out of scope for PodAerie v0.9.0.

## Privacy

All audio conversion, diarization, and speech recognition run locally. No audio or transcript text is uploaded to any third-party service.

## Third-Party Licenses

See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) for license attribution of `sherpa-onnx`, `SenseVoiceSmall`, `pyannote-segmentation-3-0`, `wespeaker_en_voxceleb_resnet34_LM`, and system `ffmpeg`.
