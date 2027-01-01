# 既存のAI CLI契約によるPodcast文字起こし

> **現在の状態（2027-01-02 更新）**: 本文書は 2027-01-01 時点の事前検討資料。v0.9.0 では外部 AI CLI 契約による音声の直接文字起こしは採用せず、ローカル文字起こし（`@podaerie/transcribe`）で生成したテキストを管理者自身の AI エージェントが下書きに変換する方式を採用した。現行仕様は [local-transcription-cli 仕様](../../../../openspec/specs/local-transcription-cli/spec.md) を参照。

2027-01-01 調査。v0.9.0の検討資料（当時は採用方式未決定）。[ローカル実行調査](local-diarization.md)と併せて参照する。

## 現在の位置付け

特定のエージェント環境に利用者を限定しないことを優先し、Agy＋Geminiの直接入力は技術調査の記録に留める。現段階でPoCや実装は予定しない。各CLIの利用者数や市場順位は未検証。次の検討順は[ローカル実行調査](local-diarization.md)を参照。

## 検討対象

個人契約の通常ログインで、日英各2〜4人、60〜120分のミックス済みMP3/M4Aを読み、時刻と回内で一貫した匿名話者IDを付けられるか。音声の直接入力、話者分離の品質、追加費用の有無をそれぞれ判定する。公式資料と手元のCLIヘルプを確認した。音声送信、課金、契約アカウントでの推論は行っていない。

| 環境 | 確認したこと | 採用判断 |
| --- | --- | --- |
| Claude Code + Claude（Haiku等、Pro/Max） | [Voice dictation](https://code.claude.com/docs/en/voice-dictation) はマイクで指示を入力する機能。[CLI仕様](https://code.claude.com/docs/en/cli-reference)で録音ファイルを直接話者別に処理する経路は確認できなかった。 | 既存の話者付き原稿の編集やローカルツールの操作を候補とする。 |
| Codex CLI + GPT（ChatGPT Plus/Pro） | [CLIリファレンス](https://developers.openai.com/codex/cli/reference/)と手元の codex-cli 0.180.0 の exec ヘルプでは添付用の --image は画像用。[音声認識API](https://developers.openai.com/api/docs/guides/speech-to-text/)の話者分離は別経路。 | 通常のCLI契約での録音ファイル直接処理は未確認。APIの機能から契約内での利用可否を推定しない。 |
| Antigravity CLI (agy) + Gemini（Google AI Pro/Ultra） | [更新履歴](https://antigravity.google/docs/changelog/?version=1.1.12)は対応モデルの read_file で音声と AudioOptions に対応し、一部の個人向けGemini経路では時間範囲を指定できる。[プラン](https://antigravity.google/docs/plans.md)に基本枠と超過クレジットの説明がある。手元の agy 1.6.4 は -p と --json-schema を提供。 | 直接入力の技術候補。時間指定が有効でも送信対象がその区間だけとは限らない。話者分離の正確さ、全編の出力、一契約で処理できる尺は未確認。 |

判定はCLIに限定した。デスクトップ・Webアプリ、別製品のGemini CLI、[Gemini API](https://ai.google.dev/gemini-api/docs/audio)や外部ツールの能力は別に扱う。非対応の断定は避け、更新時にはCLI版、モデル、認証経路、プラン、入出力上限を再確認する。

## 将来再検討する場合の検証案

1. 送信許可を得た短い試験素材をローカルで切り出す。未公開の本編を直接参照できない作業場所を使う。利用規約、保存・学習設定と出演者の同意範囲を確認する。
2. 個人契約のAgyで超過利用を無効にし、APIキーや外部認識ツールを使わず、使用前後の利用枠を記録する。モデル名、CLI版、音源形式、失敗・再試行も残す。
3. 日英それぞれで2人・4人の正解付き抜粋を試す。開始・終了時刻、匿名話者ID、原文、不明箇所を出力させる。要約、発話の脱落、相槌の取り違え、重複発話、架空の時刻を調べる。
4. 短い区間で有望なら同一人物が離れた区間で再登場する音源を使い、分割前後の話者IDと時刻を検証する。長尺での出力打ち切り、利用枠、修正時間をローカル方式と比較する。
5. 制作に使える品質と利用枠を満たす場合に限りAgy限定の直接入力を検討する。話者付き原稿の取り込みと編集は利用環境を問わず独立させる。ローカル処理を選んだ場合も原稿をクラウドのLLMに渡す際の同意を別途確認する。
