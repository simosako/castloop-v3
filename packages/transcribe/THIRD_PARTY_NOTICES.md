# Third-Party Notices

`@podaerie/transcribe` is licensed under the MIT License. It uses or downloads the following third-party components and models. No model weights or `ffmpeg` binaries are bundled in the npm tarball.

## Runtime dependency (installed via npm)

### sherpa-onnx / sherpa-onnx-node (2.0.4)
- Purpose: Local ONNX Runtime inference for speaker diarization and speech recognition
- License: Apache License 2.0
- Source: https://github.com/k2-fsa/sherpa-onnx
- License text: https://github.com/k2-fsa/sherpa-onnx/blob/master/LICENSE

## Downloaded models (cached locally on first consented download)

### sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17
- Purpose: Speech recognition (`SenseVoiceSmall`, INT8 quantized, 2024-07-17 release)
- Download URL: https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2
- SHA-256: `7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e`
- License: Code under MIT License; model weights under FunASR Model License v1.1 with official commercial-use clarification
- Sources:
  - https://github.com/FunAudioLLM/SenseVoice/blob/main/LICENSE
  - https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE
  - https://github.com/FunAudioLLM/SenseVoice/blob/main/MODEL_LICENSE.md
- Attribution: SenseVoiceSmall by FunAudioLLM / ModelScope FunASR.

### sherpa-onnx-pyannote-segmentation-3-0
- Purpose: Speaker segmentation for local diarization
- Download URL: https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2
- SHA-256: `24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488`
- License: MIT License (Copyright (c) 2022 CNRS)
- Source: https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-segmentation-models

### wespeaker_en_voxceleb_resnet34_LM.onnx
- Purpose: Speaker embedding extraction for local diarization
- Download URL: https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx
- SHA-256: `ce2c5db3fb2c438f1d58de35577c951bc27ea0d41ef74968de4a480a1a59e39b`
- License: Code under Apache License 2.0; pretrained weights under CC BY 4.0
- Sources:
  - https://github.com/wenet-e2e/wespeaker/blob/master/LICENSE
  - https://github.com/wenet-e2e/wespeaker/blob/master/docs/pretrained.md
- Attribution: WeSpeaker (`wespeaker_en_voxceleb_resnet34_LM`) by the WeNet / WeSpeaker authors.

## External system dependency (not bundled)

### ffmpeg
- Purpose: Converting input audio files to 16 kHz mono PCM WAV
- License: Environment-dependent (LGPL / GPL depending on your system build)
- Source: https://ffmpeg.org/
- `@podaerie/transcribe` does not bundle or redistribute `ffmpeg`; it invokes the user's system `ffmpeg` binary.
