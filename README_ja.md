# Castloop

[English](README.md)

**Cloudflare上で動くサーバーレスPodcastホスティング。** Castloopを使うと、個人のPodcastを自分のCloudflareアカウントでホストし、RSSとMP3をPodcastアプリに配信できます。

Show（番組）とEpisodeは、単体で動作するコマンドラインツールで管理します。メタデータはTOMLで編集し、元ファイルは非公開のR2バケットに保存します。フィード、カバー画像、音源はCloudflare経由で公開します。独自ドメインなしで `workers.dev` URLから始められます。

## Castloopでできること

- 自分のCloudflareアカウントへのセルフホスト。
- ShowとEpisodeのメタデータ、音源を管理するスタンドアロンCLI。
- RSSフィードの自動生成とEpisodeの予約公開。
- 公開用データと分けた、非公開R2バケットでの元ファイル保管。
- Castloopが運営するアカウントやアプリケーションサーバーが不要。

Castloopは開発初期のプロジェクトです。Cloudflare無料プランのテスト環境で、Podcastアプリから公開フィードを聴くところまで確認しています。デプロイ、権限設定、復旧操作の一部は、さらに検証が必要です。既存番組で利用する前に[検証記録（英語）](docs/verification.md)を確認してください。

## はじめに

1. [インストール手順](docs/installation_ja.md)に沿ってCLIをビルドし、CastloopをCloudflareにデプロイします。最初は `workers.dev` を使うため、独自ドメインは不要です。
2. インストール後は[最初のShowとEpisodeを公開するガイド](docs/getting-started_ja.md)に沿って、Showの作成、カバー画像の登録、Episodeの公開、Podcastアプリへのフィード追加を行います。

英語版はこちらです：[Installation](docs/installation.md)、[Getting started](docs/getting-started.md)。

## ドキュメント

- [インストール手順](docs/installation_ja.md) — Cloudflareの準備、デプロイ、CLI設定。
- [ShowとEpisodeを公開する](docs/getting-started_ja.md) — 最初のShowとEpisodeを作成・公開します。
- [デプロイと権限（英語）](docs/deployment.md) — 設定、認証情報、オプション機能。
- [運用ガイド（英語）](docs/operations.md) — 更新、公開停止、トラブルシューティング、復旧、バックアップ。
- [独自ドメインへの移行と復元（英語）](docs/migration-and-restore.md)。
- [検証記録（英語）](docs/verification.md) — 実施済みのテストと既知の制限。
- [MVP設計（英語）](docs/designs/castloop-mvp.md) — アーキテクチャとプロダクト方針。

## リリース

Linux x86-64、Windows x86-64、macOS arm64向けのスタンドアロンCLIは[GitHub Releases](https://github.com/simosako/castloop-v3/releases)からダウンロードできます。開発を継続中のため、デプロイ前にドキュメントと検証記録を確認してください。

## ライセンス

Castloopは[MIT License](LICENSE)で提供します。

## 開発

[Bun](https://bun.sh/)をインストールし、次のコマンドを実行します。

```sh
bun install --frozen-lockfile
bun run build:cli
bun run test:domain
bun run test:cli
bun run test:workers
bun run typecheck
```

`v*` タグをpushすると、Linux x86-64、Windows x86-64、macOS arm64向けのバイナリがビルドされ、`SHA256SUMS` とともに公開されます。
