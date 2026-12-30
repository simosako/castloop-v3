# Castloop

[English](README.md)

**自分の Cloudflare アカウントで Podcast を配信できます。** Castloop が公開用の RSS フィードを生成し、リスナーはその URL を Podcast アプリに登録して番組を聴けます。管理者が一人で、ターミナルから番組（Show）と各回（Episode）を管理する仕組みです。すぐに公開することも、日時を指定してパソコンを閉じておくこともできます。

タイトルや説明文は、単体で動くコマンドラインツール（CLI）か、手元のテキストファイル（TOML）で編集します。保存した情報は番組ごとに Cloudflare Durable Object の SQLite に記録されます。音源や画像の原本は非公開の R2 ストレージに保管し、公開用のコピーを配信します。独自ドメインがなくても `workers.dev` のアドレスで始められます。フィードを案内する前に、[独自ドメインの有無による違い](docs/delivery-domains_ja.md)を確認できます。

## Castloop でできること

- 自分の Cloudflare アカウントに配信環境を構築できます。
- 番組や各回の情報と音源を CLI から管理できます。
- 各回に個別の著者名やカバー画像を設定できます。省略した項目には番組の設定が使われます。
- MP3、M4A（AAC）、ADTS 形式の AAC を再エンコードせずに配信できます。
- [既存の番組を取り込んだり、別の配信サービスへフィードを転送したりできます（英語）](docs/migration-and-restore.md)。
- RSS フィードの自動生成と予約公開に対応しています。
- 音源や画像の原本は、公開用データと分けて非公開の R2 に保管します。
- Castloop へのアカウント登録や専用のアプリケーションサーバーは不要です。

Castloop は開発初期のプロジェクトです。Cloudflare の無料プランのテスト環境で、公開した番組を Podcast アプリで聴くところまで確認しています。デプロイ、権限設定、復旧操作の一部には追加の検証が必要です。既存の番組に導入する前に[検証記録（英語）](docs/verification.md)をご確認ください。

## はじめに

| やりたいこと | 最初に読むガイド |
| --- | --- |
| 配信環境を作る | [インストールガイド](docs/installation_ja.md)の `bun run setup` で一括構築（または[セットアップスキル](skills/castloop-setup/SKILL.md)）。Cloudflare アカウントとターミナルが必要です。無料枠を超えると料金が発生する場合があります。 |
| 新しい番組を始める | [最初の番組とエピソードを公開する](docs/getting-started_ja.md)（または[オンボーディングスキル](skills/castloop-onboarding/SKILL.md)）。公開後にアプリで再生を確認します。 |
| 既存の番組を移す | [RSS フィードの取り込み（英語）](docs/migration-and-restore.md#prepare-a-podcast-from-another-host)（または[移行スキル](skills/castloop-migrate/SKILL.md)）で各回の識別子を引き継ぎます。新しい配信を確認するまで、元のサービスを継続してください。 |
| 導入済みの番組を管理する | [公開状況の確認、編集、公開停止（英語）](docs/operations.md)（または[運用スキル](skills/castloop/SKILL.md)）を参照してください。 |

[Installation](docs/installation.md) · [Getting started](docs/getting-started.md)

## 予約を確認・変更する

作業フォルダーで[下書きに音源を登録](docs/getting-started_ja.md)してから、以下の例を試してください。`<show-id>` と `<episode-id>` は山括弧ごと実際の ID に置き換え、エピソードのタイムゾーンで未来の日時を指定します。

```sh
castloop show list
castloop episode list <show-id> --status scheduled --sort oldest
castloop episode schedule <show-id> <episode-id> --at 2030-01-03T10:00:00 --dry-run
```

プレビューに表示される協定世界時（UTC）を確認し、予約を保存するときは `--dry-run` を外します。AI エージェントでの自動化にはライフサイクル別のスキル（英語）を参照してください：[セットアップ](skills/castloop-setup/SKILL.md)・[初回公開](skills/castloop-onboarding/SKILL.md)・[移行](skills/castloop-migrate/SKILL.md)・[日常運用](skills/castloop/SKILL.md)。

## ドキュメント

- [インストール](docs/installation_ja.md) — Cloudflare の準備、デプロイ、CLI 設定
- [初めての公開](docs/getting-started_ja.md) — 最初の番組とエピソードの作成・公開
- [デプロイと権限（英語）](docs/deployment.md) — 設定、認証情報、オプション機能
- [運用ガイド（英語）](docs/operations.md) — 更新、公開停止、トラブル対応、復旧、バックアップ
- [移行と復旧（英語）](docs/migration-and-restore.md) — 配信サービスの移転、配信ドメインの変更、番組の復旧
- [検証記録（英語）](docs/verification.md) — 検証済みの範囲と既知の制限
- [設計書（英語）](docs/designs/castloop-mvp.md) — 当初の構成と、その後の仕様へのリンク

## リリース

[リリースノート（英語）](docs/release-notes.md)

Linux x86-64、Windows x86-64、macOS arm64 用の CLI は [GitHub Releases](https://github.com/simosako/castloop-v3/releases/tag/v0.6.0) からダウンロードできます。`SHA256SUMS` と照合してからお使いください。導入済みの環境はこの CLI で管理できます。初回のデプロイには同じバージョンの Worker のソースも必要です。開発中のため、デプロイ前にドキュメントと検証記録をご確認ください。

## ライセンス

Castloop は [MIT ライセンス](LICENSE)で提供します。

## 開発

[Bun](https://bun.sh/) と Node.js（24.24.0 で検証）をインストールし、ローカルで以下を実行します。

```sh
bun install --frozen-lockfile
bun run build:cli
bun run test:domain
bun run test:cli
bun run test:workers
bun run typecheck
```

`v*` タグをプッシュすると、Linux x86-64、Windows x86-64、macOS arm64 用のバイナリがビルドされ、`SHA256SUMS` とともに公開されます。
