# Cloudflare に PodAerie をインストールする

[English](installation.md)

このガイドでは、npm から PodAerie をインストールし、自分の Cloudflare アカウントへ `workers.dev` URL（または任意の独自配信ドメイン）でデプロイしてローカルの CLI ワークスペースを設定します。独自ドメインとの違いは[配信ドメインの選び方](delivery-domains_ja.md)をご覧ください。設定後は[初回公開ガイド](getting-started_ja.md)に沿って番組とエピソードを公開できます。

PodAerie（旧称 Castloop）は開発中です。独立した Cloudflare のテスト環境でデプロイから公開までを確認しています。検証済みの範囲や注意点は[検証記録（英語）](verification.md)にまとめています。既存の番組で使う前にテスト環境でお試しください。

`podaerie setup` は、npm パッケージに同梱されたビルド済みアーティファクトから 3 つの Worker をデプロイします。管理用 Worker が認証済みの変更を受け付け、非公開のコピー用 Worker がファイルを転送し、配信用 Worker がリスナーに番組を届けます。**リスナーに案内するのは配信用の URL だけです。**

## 事前準備

以下を用意してください。

- Workers が利用でき、`workers.dev` サブドメインを登録済みで、R2 が有効な Cloudflare アカウント。Worker と R2 バケットを作成する権限が必要です。必要な課金設定や規約への同意はアカウント所有者が行ってください。無料枠を超えると料金が発生する場合があります。
- [Node.js](https://nodejs.org/) `>=22.23.0`（Node 22 LTS または Node 24 LTS）と `npm`。Git クローン、Bun、Wrangler、Python、curl は不要です。
- 番組を公開するとき：MP3、M4A（AAC）、ADTS 形式の AAC のいずれかの音源と、一辺 1400〜3000 ピクセルの正方形で透過のない RGB の JPEG または PNG カバー画像。公開する権利のある素材を使ってください。

認証情報を Git に登録したり、コマンドの引数や共有端末に入力したりしないでください。管理者トークンと R2 の認証情報は安全な場所にバックアップしてください。

## 1. `cf` と `podaerie` をインストールする

Cloudflare 公式 CLI（`cf`）と PodAerie を npm でグローバルインストールします。

```sh
npm install -g cf podaerie
podaerie --version
```

短縮コマンド `podae` も同時に導入されます（例：`podae show list` は `podaerie show list` と同じです）。

続いてターミナルから Cloudflare にログインします。

```sh
cf auth login
```

代わりに環境変数 `CLOUDFLARE_API_TOKEN` を使うこともできます（必要な権限は[デプロイと権限（英語）](deployment.md#cloudflare-api-tokens)を参照してください）。

## AI エージェント用スキル

Claude Code、Codex、Gemini CLI、Cursor などで使うスキルは、リポジトリをクローンせずにプロジェクトに追加できます。

```sh
npx skills add simosako/podaerie
```

全プロジェクトで使うには `-g` を付けます。セットアップだけなら `--skill podaerie-setup` を付けます。

- [`podaerie-setup`](../skills/podaerie-setup/SKILL.md) — Worker のデプロイと更新
- [`podaerie-onboarding`](../skills/podaerie-onboarding/SKILL.md) — 番組の作成と初回公開
- [`podaerie-migrate`](../skills/podaerie-migrate/SKILL.md) — RSS フィードの取り込みと配信元の移行
- [`podaerie`](../skills/podaerie/SKILL.md) — エピソードの管理、公開予約、復旧

スキルの更新には `npx skills update`、CLI の更新には `npm install -g podaerie@latest` を使います。

## 2. `podaerie setup` をプレビューして実行する

`podaerie setup` は、R2 バケット作成（`r2.dev` 無効検証＋7 日間の未完了マルチパート中止ルール設定）、最小権限の R2 S3 認証情報の自動発行、3 つの Worker の依存順序デプロイ（`placeholder -> copier -> management -> delivery`）、401/200 疎通検証、ローカル CLI ワークスペースと認証情報プロファイルの初期化までを 1 コマンドで完了します。

まず `--dry-run` で作成予定のリソースを確認します（Cloudflare・ローカルともに変更しません）。

```sh
podaerie setup --prefix my-podcast --workspace ~/podaerie-workspace --dry-run
```

複数の Cloudflare アカウントにアクセスできる場合は `--account-id <32桁のID>` も指定します。内容を確認したら実行します。

```sh
podaerie setup --prefix my-podcast --workspace ~/podaerie-workspace
```

- **独自配信ドメインの自動設定（任意）**: 初回作成時または `--update` 時に `--custom-domain <host>`（必要に応じ `--zone-id <id>`）を指定すると、DNS 衝突チェック（`DNS:Read`）、R2 独自ドメインの接続（最小 TLS 1.2）、PodAerie 専用の単一キャッシュルール（`podaerie_cache_<prefix>`）の作成・更新、ゾーン限定 `ZONE_PURGE_TOKEN` の管理用 Worker への設定までを自動で実行します。必要な Cloudflare 権限は[デプロイと権限（英語）](deployment.md#cloudflare-api-tokens)、運用上の違いは[配信ドメインの選び方](delivery-domains_ja.md)を参照してください。
  ```sh
  podaerie setup --update --workspace ~/podaerie-workspace --custom-domain podcasts.example.com --dry-run
  podaerie setup --update --workspace ~/podaerie-workspace --custom-domain podcasts.example.com
  ```
  既存の番組は引き続き `workers.dev` で配信されます。エピソードを 1 件以上公開した後、`podaerie delivery migrate --to https://podcasts.example.com` と `podaerie check --delivery` で番組ごとに切り替えます。
- **手動 R2 キーのフォールバック**: 使用中の Cloudflare 認証情報にアカウント API トークン作成権限がない場合（またはダッシュボードで手動作成したキーを使いたい場合）は、`--manual-r2-keys` を指定してください（`workers.dev` のみの構成では権限エラー時に自動でフォールバックします）。環境変数（`PODAERIE_CLI_R2_*`、`PODAERIE_WORKER_R2_*`）または端末の非表示プロンプトから入力できます。
- **認証情報の上書き保護**: `~/.config/podaerie/credentials.toml`（または `$XDG_CONFIG_HOME/podaerie/credentials.toml`、権限 `0600`）に `[profiles.<prefix>]` 単位で保存され、同じプロファイルの認証情報がある場合は確認または `--force` なしに上書きしません。

## 3. 接続を確認する

ワークスペースへ移動し、疎通を確認します。

```sh
cd ~/podaerie-workspace
podaerie auth list --json
podaerie show list --json
```

新しい環境なら `"shows":[]`、`"issues":[]`、`"exit_code":0` が表示されます。新規作成した `workers.dev` ルートは Cloudflare のエッジ伝播完了まで 30〜60 秒ほど一時的に HTTP `404` を返すことがあるため、直後の `podaerie show list` や `podaerie check --delivery` が `404` になった場合は少し待って再試行してください。

## PodAerie と Worker のアップデート

CLI の更新はどの OS でも同じコマンドで実行できます。

```sh
npm install -g podaerie@latest
podaerie --version
```

新しいバージョンに同梱された Worker を、R2 バケットやシークレットを保持したまま再デプロイします。

```sh
podaerie setup --update --workspace ~/podaerie-workspace --dry-run
podaerie setup --update --workspace ~/podaerie-workspace
```

## 別のパソコンから管理する

日々の管理コマンド（`show`、`episode`、`pull`、`push`、`check`、`import` など）には `cf` は**不要**です。別のパソコンでは次の手順だけで管理できます。

1. Node.js `>=22.23.0` を入れ、`npm install -g podaerie` を実行します。
2. ワークスペースの非秘密設定（`.podaerie/config.toml`）をコピーし、`~/.config/podaerie/credentials.toml`（または `podaerie auth set` / 環境変数 `PODAERIE_*`、詳細は[運用ガイド（英語）](operations.md#workspace-and-credentials)）に同じ環境の認証情報を設定します。
3. ワークスペース内で `podaerie pull` を実行して編集用の TOML メタデータを取得します。

## 次のステップ

- すでに番組を配信している場合は、[既存のフィードを取り込んでください（英語）](migration-and-restore.md#prepare-a-podcast-from-another-host)（または[移行スキル](../skills/podaerie-migrate/SKILL.md)）。
- 新しい番組なら[初回公開ガイド](getting-started_ja.md)（または[オンボーディングスキル](../skills/podaerie-onboarding/SKILL.md)）へ進んでください。
- アーキテクチャ、Worker のバインディング、必要な権限、メール通知や外部フィード転送などのオプション機能は[デプロイと権限（英語）](deployment.md)を参照してください。
- 日常の更新、トラブル対応、復旧、バックアップは[運用ガイド（英語）](operations.md)を参照してください。
