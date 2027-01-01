# PodAerie

[English](README.md)

**自分の Cloudflare アカウントで Podcast を配信できます。** PodAerie が公開用の RSS フィードを生成し、リスナーはその URL を Podcast アプリに登録して番組を聴けます。管理者が一人で、ターミナルから番組（Show）と各回（Episode）を管理する仕組みです。すぐに公開することも、日時を指定してパソコンを閉じておくこともできます。

タイトルや説明文は CLI（`podaerie`、短縮エイリアス `podae`）か、手元のテキストファイル（TOML）で編集します。保存した情報は番組ごとに Cloudflare Durable Object の SQLite に記録されます。音源や画像の原本は非公開の R2 ストレージに保管し、公開用のコピーを配信します。独自ドメインがなくても `workers.dev` のアドレスで始められます。フィードを案内する前に、[独自ドメインの有無による違い](docs/delivery-domains_ja.md)を確認できます。

## PodAerie でできること

- `podaerie setup` で自分の Cloudflare アカウントに配信環境を一括構築できます。
- npm から導入できるクロスプラットフォームの Node.js CLI（`podaerie` / `podae`）で番組や各回の情報と音源を管理できます。
- 各回に個別の著者名やカバー画像を設定できます。省略した項目には番組の設定が使われます。
- MP3、M4A（AAC）、ADTS 形式の AAC を再エンコードせずに配信できます。
- [既存の番組を取り込んだり、別の配信サービスへフィードを転送したりできます（英語）](docs/migration-and-restore.md)。
- RSS フィードの自動生成と予約公開に対応しています。
- 音源や画像の原本は、公開用データと分けて非公開の R2 に保管します。
- PodAerie へのアカウント登録や専用のアプリケーションサーバーは不要です。

PodAerie（v0.7.0 で Castloop / 旧リポジトリ `castloop-v3` から改名）は開発初期のプロジェクトです。Cloudflare の無料プランのテスト環境で、公開した番組を Podcast アプリで聴くところまで確認しています。デプロイ、権限設定、復旧操作の一部には追加の検証が必要です。既存の番組に導入する前に[検証記録（英語）](docs/verification.md)をご確認ください。

## クイックインストール

[Node.js](https://nodejs.org/) `>=22.23.0`（Node 22 LTS または Node 24 LTS）と、Workers および R2 が有効な Cloudflare アカウントがあれば始められます。

**v0.8.0 からの移行**　旧版を `npm uninstall -g podaerie` で削除してから `npm install -g @podaerie/cli` を実行します。設定や認証情報は引き継がれ、Worker の更新は不要です。

```sh
npm install -g cf @podaerie/cli
cf auth login
podaerie setup --prefix my-podcast --workspace ~/podaerie-workspace --dry-run
podaerie setup --prefix my-podcast --workspace ~/podaerie-workspace
```

`podaerie` と短縮コマンド `podae` はどちらも同じ CLI を呼び出します。アップデートも共通コマンドで行えます。

```sh
npm install -g @podaerie/cli@latest
podaerie --version
```

## はじめに

| やりたいこと | 最初に読むガイド |
| --- | --- |
| 配信環境を作る | npm で `cf` と `@podaerie/cli` を導入し、[インストールガイド](docs/installation_ja.md)の `podaerie setup` で一括構築（または[セットアップスキル](skills/podaerie-setup/SKILL.md)）。無料枠を超えると料金が発生する場合があります。 |
| 新しい番組を始める | [最初の番組とエピソードを公開する](docs/getting-started_ja.md)（または[オンボーディングスキル](skills/podaerie-onboarding/SKILL.md)）。公開後にアプリで再生を確認します。 |
| 既存の番組を移す | [RSS フィードの取り込み（英語）](docs/migration-and-restore.md#prepare-a-podcast-from-another-host)（または[移行スキル](skills/podaerie-migrate/SKILL.md)）で各回の識別子を引き継ぎます。新しい配信を確認するまで、元のサービスを継続してください。 |
| 導入済みの番組を管理する | [公開状況の確認、編集、公開停止（英語）](docs/operations.md)（または[運用スキル](skills/podaerie/SKILL.md)）を参照してください。 |
| 番組ごとの編集ルールを整える | 確定した編集方針を `production/<show-id>/GUIDE.md` にまとめます（[編集ガイドスキル](skills/podaerie-editorial/SKILL.md)）。 |
| 下書き・任意の文字起こしを行う | 持ち込み文字起こし（BYO）の再利用や、任意のローカル文字起こし（`@podaerie/transcribe`）を `production/<show-id>/episodes/<episode-key>/` で扱います（[制作・文字起こしスキル](skills/podaerie-produce/SKILL.md)）。 |

[Installation](docs/installation.md) · [Getting started](docs/getting-started.md)

## 予約を確認・変更する

作業フォルダーで[下書きに音源を登録](docs/getting-started_ja.md)してから、以下の例を試してください。`<show-id>` と `<episode-id>` は山括弧ごと実際の ID に置き換え、エピソードのタイムゾーンで未来の日時を指定します。

```sh
podaerie doctor
podaerie status
podaerie status --local
podaerie show list
podaerie episode list <show-id> --status scheduled --sort oldest
podaerie episode schedule <show-id> <episode-id> --at 2030-01-03T10:00:00 --dry-run
```

目的に合わせて確認コマンドを使い分けてください。

- `podaerie doctor [--json]` — 番組がまだない環境や `cf` 未導入の端末でも、ローカル設定・プロファイル認証情報・管理 API 互換性・R2 管理バケットの一覧取得（`ListObjectsV2`）を読み取り専用で診断します。
- `podaerie status [--show <show-id>] [--local] [--json]` — 記録済みのエピソード件数、番組の公開停止・リストア保留・取り下げ状況、ローカル TOML の変更、保留中の操作 ID、直近の次回公開予定時刻（ISO 8601 UTC、例: `2030-01-03T10:00:00.000Z (UTC)`）をまとめて確認します。
- `podaerie check --show <show-id> --delivery [--json]` — メタデータ検証と公開フィード・サンプル音源 1 件の実際の到達確認を行います（記録済みの公開状態は現在の配信到達性を保証しません）。
- `podaerie check --delivery --episode <episode-id> [--show <show-id>] [--json]` — 特定のエピソードについて、公開 RSS 内の GUID・enclosure URL の一致、音源の `HEAD`、および `bytes=0-0` の Range 応答を段階別に確認します（番組が 1 件だけのワークスペースでは `--show` を省略できます。なお、Range 確認だけでは全編の再生可否は保証されません）。

プレビューに表示される協定世界時（UTC）を確認し、予約を保存するときは `--dry-run` を外します。

## AI エージェント用スキル

`podaerie init` または `podaerie setup` での新規構築時に、作業フォルダー直下に `AGENTS.md` を作成します。既存の指示は上書きしません。[カスタマイズ方法](docs/getting-started_ja.md#agentsmd-のカスタマイズ)も参照してください。スキルは任意で、別途インストールします。

Claude Code、Codex、Gemini CLI、Cursor などで使うスキルは、リポジトリをクローンせずにプロジェクトに追加できます。

```sh
npx skills add simosako/podaerie
```

全プロジェクトで使うには `-g` を付けます。セットアップだけなら `--skill podaerie-setup` を付けます。

- [`podaerie-setup`](skills/podaerie-setup/SKILL.md) — Worker のデプロイと更新
- [`podaerie-onboarding`](skills/podaerie-onboarding/SKILL.md) — 番組の作成と初回公開
- [`podaerie-migrate`](skills/podaerie-migrate/SKILL.md) — RSS フィードの取り込みと配信元の移行
- [`podaerie`](skills/podaerie/SKILL.md) — エピソードの管理、公開予約、復旧
- [`podaerie-editorial`](skills/podaerie-editorial/SKILL.md) — 番組ごとの編集ガイド（`production/<show-id>/GUIDE.md`）の作成・参照・更新
- [`podaerie-produce`](skills/podaerie-produce/SKILL.md) — エピソード制作下書き・持ち込み文字起こし再利用・任意のローカル文字起こし（`production/<show-id>/episodes/<episode-key>/`）

## 任意のローカル文字起こし（`@podaerie/transcribe`）

PodAerie 本体（`@podaerie/cli`）にはネイティブ文字起こしライブラリやモデル重みを含めていません。タイトル・概要・Shownote・チャプター候補の下書き作成向けに CPU のみのローカル文字起こし・話者分離を使いたい場合（全文書き起こし公開は v0.9.0 のスコープ外）、システムに `ffmpeg`、`tar`、`bzip2` を導入し、別パッケージを利用します。

```sh
npx @podaerie/transcribe --help
npm install -g @podaerie/transcribe
podaerie-transcribe episode.mp3 --out-dir production/<show-id>/episodes/<episode-key> --speakers 2 --language ja
```

初回のモデル取得には明示的な同意（対話確認または `--accept-download`）が必要で、SHA-256 検証済みのモデルはワークスペース外のキャッシュ（`~/.cache/podaerie/transcribe/models/` または `PODAERIE_TRANSCRIBE_CACHE_DIR`）に保存されます。詳細は [`@podaerie/transcribe`](packages/transcribe/README.md) と[サードパーティライセンス表記](packages/transcribe/THIRD_PARTY_NOTICES.md)を参照してください。外部ツールで作成済みの文字起こしがある場合は `production/<show-id>/episodes/<episode-key>/` に置くだけで、`@podaerie/transcribe` を使わずに `podaerie-produce` で再利用できます。

スキルの更新には `npx skills update`、CLI の更新には `npm install -g @podaerie/cli@latest` を使います。

## ドキュメント

- [インストール](docs/installation_ja.md) — npm インストール、Cloudflare の準備、独自ドメイン設定、複数端末での利用
- [初めての公開](docs/getting-started_ja.md) — 最初の番組とエピソードの作成・公開
- [デプロイと権限（英語）](docs/deployment.md) — 構成、認証情報、権限、オプション機能
- [運用ガイド（英語）](docs/operations.md) — 更新、公開停止、トラブル対応、復旧、バックアップ
- [移行と復旧（英語）](docs/migration-and-restore.md) — 配信サービスの移転、配信ドメインの変更、番組の復旧
- [検証記録（英語）](docs/verification.md) — 検証済みの範囲と既知の制限
- [設計書（英語）](docs/designs/castloop-mvp.md) — 当初の構成と、その後の仕様へのリンク

## リリース

[リリースノート（英語）](docs/release-notes.md)

PodAerie は npm パッケージ（`@podaerie/cli`）として配布し、変更履歴は [GitHub Releases](https://github.com/simosako/podaerie/releases) に公開しています。開発中のため、デプロイ前にドキュメントと検証記録をご確認ください。

## ライセンス

PodAerie は [MIT ライセンス](LICENSE)で提供します。

## 開発

Node.js `>=22.23.0`（Node 22 / Node 24 で検証）をインストールし、ローカルで以下を実行します。

```sh
npm ci
npm run build:cli
node --test scripts/publish-packages.test.mjs
npm run test:domain
npm run test:cli
npm run test:transcribe
npm run test:setup
npm run test:workers
npm run typecheck
npm run verify:bundles
```

`v*` タグをプッシュすると、テストと隔離環境での `npm pack` 検証を実行したうえで `@podaerie/cli` と `@podaerie/transcribe` を npm へ provenance 付きで公開し、GitHub Release を作成します。
