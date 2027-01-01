# 話者分離付き文字起こしAPIの比較

> **現在の状態（2027-01-02 更新）**: 本文書は 2027-01-01 時点の事前比較資料。v0.9.0 では外部文字起こし API を採用せず、ローカル実行（`@podaerie/transcribe`）を採用してリリース済み。現行仕様は [local-transcription-cli 仕様](../../../../openspec/specs/local-transcription-cli/spec.md) を参照。外部 API は将来ローカル実行で対応できない要件が出た場合の比較記録として残す。

2027-01-01 調査（当時は採用先未決定）。[ローカル実行](local-diarization.md)が実用に届かない場合の候補。契約・課金・音声送信・実測はしていない。

## 費用の目安

編集済みの単一ミックスを非リアルタイムで各回1度処理する。米ドルで、無料特典、税、為替、再試行、オプションを除く。月額は利用量換算。最低入金額や残高期限によって実際の支払額は変わる。

| 候補と公式料金 | 60分 | 120分 | 60分×月4回 | 120分×月4回 |
| --- | ---: | ---: | ---: | ---: |
| [Soniox Async](https://soniox.com/pricing) | 0.10 | 0.20 | 0.40 | 0.80 |
| [AssemblyAI Universal-2](https://www.assemblyai.com/pricing) | 0.17 | 0.34 | 0.68 | 1.36 |
| [ElevenLabs Scribe v3](https://elevenlabs.io/pricing/api) | 0.20 | 0.40 | 0.80 | 1.60 |

- Sonioxを最初の比較候補とする。[話者分離込み](https://soniox.com/speech-to-text/features/diarization)の公称概算。[非同期の上限](https://soniox.com/docs/stt/async/limits-and-quotas)は300分。[話者分離](https://soniox.com/docs/stt/concepts/speaker-diarization)は最大15人。ファイルサイズ上限内なら分割を避けられる。トークン単位の結果を時刻と話者でまとめる。
- AssemblyAIは基本0.15ドルに話者分離0.02ドルを加算。[発話単位の出力と人数指定](https://www.assemblyai.com/docs/speech-to-text/speaker-diarization)が利点。[保持・学習利用条件](https://www.assemblyai.com/docs/faq/what-is-assemblyais-data-retention-policy)を確認する。
- ElevenLabsは[話者ラベルと人数上限の指定](https://elevenlabs.io/docs/api-reference/speech-to-text/convert.md)が可能。出力の発話単位への整形、契約プランごとの保存設定と課金を確認する。

## 採用前の検証

1. 公式料金とモデルの提供状況、日本からの個人契約、最低入金額・有効期限、保存期間・学習利用・削除方法を再確認する。未公開音源は外部送信の承認を得る。ローカル処理の失敗時も自動送信しない。
2. 許可済みの日英各2人・4人のMP3とM4Aで、時刻、話者の取り違え、相槌、固有名詞、手修正時間をローカルと同じ基準で比較する。対応言語や最大人数だけで品質を判断しない。
3. 長尺では全編の話者IDの安定性、末尾の欠落、実際の課金、再試行時の二重課金対策、原音と結果の削除を確かめる。
