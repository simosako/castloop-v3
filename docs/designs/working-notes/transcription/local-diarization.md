# Podcast文字起こしと話者分離のローカル実行調査

> **現在の状態（2027-01-02 更新）**: 本文書は 2027-01-01 時点の事前検討資料であり、「採用方式・リリース時期は未決定」という記述は当時のものである。ローカル文字起こしは `sherpa-onnx-node` + `SenseVoice`（`2024-07-17 int8`、CPU のみ、話者数指定対応の話者分離）を採用し、独立パッケージ `@podaerie/transcribe`（`podaerie-transcribe`）として v0.9.0 でリリース済み。現行の正式仕様は [local-transcription-cli 仕様](../../../../openspec/specs/local-transcription-cli/spec.md) と [パッケージ README](../../../../packages/transcribe/README.md) を参照。全文書き起こしの公開は引き続きスコープ外。

2027-01-01 • v0.9.0の検討資料（当時は採用方式・対応環境・リリース時期が未決定だった）。公開資料の調査と設計上の考察をまとめた記録であり、その後 [ベンチマーク結果](experiment-results.md) で実音声検証を行い上記の方式を採用した。

## 判断したいこと

管理者の2番組はいずれも複数人の対談で、ときに4人になる。日本語と英語を初期対象とし、複数人の発言を区別できる手段を重視する。目的はタイトル、Shownote、チャプター候補の制作支援。全文の公開やRSSへの追加は別途検討する。

ローカルで時刻・話者付きの下書きを生成する手段はある。最大の未確認事項は、4人の自然な会話で話者を直す時間と、一般的なPCでの準備・処理の負担。無料で使えるモデルにも、初回登録、ダウンロード、環境構築、保守の負担がある。

## 利用条件と未決事項

- 編集済みの配信用音源1本で制作を開始できること。話者別の生音源は検証用の比較材料に限り、利用者に要求しない。文字起こしや話者分離が使えない場合も配信できること。
- ローカル実行では音声認識と話者分離の両方でCPUのみの構成を優先する。GPUやMetalは任意の高速化手段とする。
- 標準手順ではHugging Faceへの登録、トークン発行、Pythonやuvの準備を避ける。それらが品質面で有利なら希望者向けの追加手順として比較する。
- 標準構成に話者分離を含めるかは検証後に判断する。話者情報が得られない場合の下書きでは、特定の人物への発言の帰属を避ける。

## 入力による分岐

- **既存の文字起こし**。まず音声との版の一致、タイムスタンプ、話者ラベルを確認する。TXT、SRT、VTTという拡張子だけでは話者情報の有無を判断できない。不足を明示し、同じ素材を無断で再処理しない。
- **話者別トラック（検証用）**。話者とトラックの対応を確認し、各トラックを文字起こしして時刻順に統合する。同期ずれ、マイクへの回り込み、無音区間を確認する。配信版の編集で削除された会話を原稿に戻さない。チャプター用の時刻は最終音源で照合する。トラック数に応じて計算量が増え得る。
- **ミックス済み音声**。時刻付き音声認識と発話区間の話者分離を行い、両者を時刻で突き合わせる。人数が分かる回は人数指定と自動推定を比較する。分割した場合、各区間の SPEAKER_00 が同じ人物とは限らない。

話者分離は「いつ、どの匿名話者が話したか」を推定する。実名は自己紹介や番組ガイドを参考に管理者が確認する。同時発話した全員の音声を復元する処理は別に必要になる。話者が不明な部分や発話の重なりを残せると、誤った発言の引用を減らせる。原稿作成用の出力候補は開始・終了時刻、回内で一貫する話者ID、発話本文、要確認箇所。保存形式は未決定。

## 比較する構成

| 候補 | 導入するもの | 選定理由と注意点 |
| --- | --- | --- |
| 一体型の比較基準 | [WhisperX](https://github.com/m-bain/whisperX)、Python、PyTorch、音声処理環境、認識・時刻合わせ・話者分離モデル | CLIで一連の処理を試せる。日本語と英語で時刻合わせを確認する。重複発話に制約がある。 |
| A 精度を検証 | [pyannote.audio](https://github.com/pyannote/pyannote-audio) と [Community-1](https://huggingface.co/pyannote/speaker-diarization-community-1)、OS別のWhisper実装 | 人数指定と自動推定が可能。通常の話者区間と、認識結果に合わせやすい排他的な区間を比較する。初回はHugging Faceアカウント、利用条件への同意、トークンが必要。モデル取得後はローカル読込が可能。 |
| B 導入負担を検証 | [whisper.cpp](https://github.com/ggml-org/whisper.cpp) と [sherpa-onnx](https://k2-fsa.github.io/sherpa/onnx/speaker-diarization/index.html)、区間検出と話者特徴抽出のONNXモデル | CPUと登録不要の構成を検証する。候補はpyannote segmentationと3D-SpeakerまたはWeSpeaker。重みごとの取得条件とライセンス、日本語対談の精度を確認する。 |

Aの音声認識にはApple Siliconで[mlx-whisper](https://pypi.org/project/mlx-whisper/)またはMetal対応のwhisper.cpp、Windows・Linuxで[faster-whisper](https://github.com/SYSTRAN/faster-whisper)またはwhisper.cppを検討する。CUDAを使う場合はドライバーとライブラリの組み合わせを記録する。比較用に同一の多言語Whisperモデルと設定を使い、話者分離だけを入れ替える試験も行う。

追加候補はApple Silicon向けの[FluidAudio](https://github.com/FluidInference/FluidAudio)、[Senko](https://github.com/narcotic-sh/senko)、NVIDIA環境での[Sortformer](https://huggingface.co/nvidia/diar_streaming_sortformer_4spk-v2.1)。日英の同条件で比較できる実測値はまだない。[多言語話者分離の評価研究](https://arxiv.org/abs/2509.26177)の日本語データには電話会話が使われており、4人のPodcastに対する製品精度の予測には使わない。

## 検証計画

1. 使用許可のある日英各2人・4人のミックスを用意する。相槌、笑い、割り込み、音量差、製品名、英語が混ざる日本語を含める。同じ回の個別トラックを取得できれば比較する。
2. まず短い抜粋で発話時刻と話者の正解を手作業で用意する。発話の見落とし、誤検出、取り違えを話者分離誤り率（DER）で測る。重複発話の扱いと境界の許容幅を記録する。文字認識は日本語の文字誤り率（CER）、英語の単語誤り率（WER）で別に評価する。
3. 60〜120分の通し処理で後半の話者ID入れ替わり、分割境界の欠落・重複、時刻ずれを確認する。Shownoteに使う発言の誤帰属と、人間が修正に要した時間を重視する。
4. GPUのないLinux VPSとMac M4でCPUのみの処理を先に測定する。利用可能ならMetalやNVIDIA GPUによる高速化も比較する。これは試験機の候補であり最低要件は未確定。OS、実装・モデルの版、量子化、初回設定時間、ダウンロード量、ピークRAM・VRAM、処理時間と音源尺の比を記録する。
5. 各モデルを取得後、ネットワークを切って再実行する。途中失敗後の再開、手修正の保持、秘密情報を含まないログも確認する。未公開音声の外部送信は事前承認を必須とする。

## 次の判断

PodAerie本体のnpm依存を増やさず、Skillから外部ツールを呼ぶ案を優先して検証する。話者分離の品質と修正時間が同等なら初期設定が簡単な構成を優先する。採用前にはモデルの取得条件、再配布条件、依存関係を再確認する。

まず、Node.jsからCPUのみで実行できる構成を調べる。独立したnpmパッケージの配布可否、ビルド不要の対応環境、音源のデコード、モデル取得と再配布条件を確認する。[CLI契約の調査](cli-subscriptions.md)は参考資料として残す。

ローカル方式が精度、修正時間、処理時間、導入負担の面で実用に届かない場合は、[低価格の外部API](external-apis.md)を次に比較する。日英2〜4人の話者分離と時刻情報を含む60分・120分あたりの総額、長尺制限、再試行時の課金、音声の保存・削除条件を評価する。外部送信や課金への自動切り替えは行わない。

## 追加調査A（2027-01-01） Node.jsからCPUで実行する構成

最初の検証候補は [sherpa-onnx-node 2.0.4](https://registry.npmjs.org/sherpa-onnx-node/2.0.4)。npmのメタデータでLinux・macOSのx64とarm64、Windowsのx64・arm64・ia32用の任意依存を確認した。[Node.js実装](https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.4/scripts/node-addon-api/lib/sherpa-onnx.js)は OfflineRecognizer、Vad、OfflineSpeakerDiarization を公開している。対応環境では利用者によるビルド、Python、uvが不要になる見込み。ネイティブバイナリのロード可否は実機で確認する。npmの任意依存を省く環境にも注意する。

1. 編集済みMP3/M4AをシステムのFFmpegで16 kHzモノラルPCMに変換する。現段階で追加ソフト不要とは言えない。FFmpegを同梱する場合は別途、配布サイズ、ビルド構成とライセンスを確認する。
2. 音声認識には[多言語WhisperのONNX版](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models)、話者分離には[区間検出モデル](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-segmentation-models)と[話者特徴抽出モデル](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-recongition-models)を別途取得する案。pyannote segmentationと3D-Speaker等について、登録なしでの入手、元の重みと変換済みモデルの利用・再配布条件を個別確認してから選ぶ。
3. [話者分離のJS実装](https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.4/scripts/node-addon-api/lib/non-streaming-speaker-diarization.js)はFloat32Arrayを同期処理する。全編で話者IDを付け、短い区間ごとの認識結果を元の時刻に戻して統合する。話者交代や重複は要確認とする。120分の16 kHzモノラルFloat32は入力だけで約461 MB。モデル、コピー、作業領域を含むピークメモリとCPU時間は未実測。
4. 認識品質や時刻精度が不足する場合は話者分離を固定し、認識のみ [whisper.cppのNodeバインディング](https://www.npmjs.com/package/@fugood/whisper.node) と比較する。LinuxのCPU命令、glibc要件、GPU用任意依存の取得量を確認する。

独立したnpm CLIを候補とし、PodAerie本体へのモデルやネイティブ依存の追加は避ける。まずLinux VPSとMac M4で短い実音声を比較し、有望な構成で長尺試験に進む。配布物のインストール、モデル取得、音声処理は今回の資料調査では実施していない。
