# Cloudflare に PodAerie をインストールする

[English](installation.md)

このガイドでは、npm から PodAerie をインストールし、自分の Cloudflare アカウントへ `workers.dev` URL（または任意の独自配信ドメイン）でデプロイしてローカルの CLI ワークスペースを設定します。独自ドメインとの違いは[配信ドメインの選び方](delivery-domains_ja.md)をご覧ください。設定後は[初回公開ガイド](getting-started_ja.md)に沿って番組とエピソードを公開できます。

PodAerie（旧称 Castloop）は開発中です。独立した Cloudflare のテスト環境でデプロイから公開までを確認しています。検証済みの範囲や注意点は[検証記録（英語）](verification.md)にまとめています。既存の番組で使う前にテスト環境でお試しください。

`podaerie setup` は、npm パッケージに同梱されたビルド済みアーティファクトから 3 つの Worker をデプロイします。管理用 Worker が認証済みの変更を受け付け、非公開のコピー用 Worker がファイルを転送し、配信用 Worker がリスナーに番組を届けます。**リスナーに案内するのは配信用の URL だけです。**

## 事前準備

以下を用意してください。

- Workers が利用でき、`workers.dev` サブドメインを登録済みで、R2 が有効な Cloudflare アカウント。Worker と R2 バケットを作成する権限が必要です。必要な課金設定や規約への同意はアカウント所有者が行ってください。無料枠を超えると料金が発生する場合があります。
- [Node.js](https://nodejs.org/) `>=22.23.0`（Node 22 LTS または Node 24 LTS）と `npm`。Git クローン、Bun、Wrangler、Python、curl は不要です。インストール前に使用中のバージョンを確認してください。
  ```sh
  node -v
  npm -v
  ```
- 番組を公開するとき：MP3、M4A（AAC）、ADTS 形式の AAC のいずれかの音源と、一辺 1400〜3000 ピクセルの正方形で透過のない RGB の JPEG または PNG カバー画像。公開する権利のある素材を使ってください。

認証情報を Git に登録したり、コマンドの引数や共有端末に入力したりしないでください。管理者トークンと R2 の認証情報は安全な場所にバックアップしてください。

### 起動時のトラブルシューティングと `cf` が必要な場面

- **CLI が起動しない、または構文・モジュールエラーが出る場合**：Node.js 自体が CLI を起動できない状態では `podaerie doctor` も実行できません。まず `node -v` で `>=22.23.0` が `PATH` の先頭にあることを確認し、続いて `podaerie --version` が動作することを確認してください。`npm install -g @podaerie/cli` の後にコマンドが見つからない場合は `npm prefix -g` の `bin` ディレクトリが `PATH` に含まれているか確認してください。
- **`cf` が必要な場面**：`cf`（`npm install -g cf`）が必要なのは、`podaerie setup`（`podaerie setup --update` を含む）および `podaerie upgrade` の Worker 更新実行時**だけ**です。読み取り専用の `podaerie upgrade --check` や日常の運用コマンド（`doctor`、`status`、`show`、`episode`、`pull`、`push`、`check`、`import`、`recover`、`restore`、`cleanup`）は `cf` を呼び出さず、`cf` 未導入の 2 台目のパソコンでもそのまま利用できます。

## 1. `cf` と `@podaerie/cli` をインストールする

Cloudflare 公式 CLI（`cf`）と PodAerie を npm でグローバルインストールします。

```sh
npm install -g cf @podaerie/cli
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
- [`podaerie-editorial`](../skills/podaerie-editorial/SKILL.md) — 番組ごとの編集ガイド（`production/<show-id>/GUIDE.md`）の作成・参照・更新
- [`podaerie-produce`](../skills/podaerie-produce/SKILL.md) — エピソード制作下書き・持ち込み文字起こし再利用・任意のローカル文字起こし（`production/<show-id>/episodes/<episode-key>/`）

スキルの更新には `npx skills update`、CLI の更新には `npm install -g @podaerie/cli@latest` を使います。

### 任意のローカル文字起こしパッケージ（`@podaerie/transcribe`）

`@podaerie/cli` 本体には音声認識バイナリやモデル重みを同梱していません。CPU のみのローカル文字起こし・話者分離（`podaerie-transcribe`）を使う場合は、システムに `ffmpeg`、`tar`、`bzip2` を導入したうえで次を実行します。

```sh
npx @podaerie/transcribe --help
# またはグローバルインストール:
npm install -g @podaerie/transcribe
```

モデル重みは初回に明示的な同意（対話確認または `--accept-download`）を得たうえでのみ `~/.cache/podaerie/transcribe/models/`（`PODAERIE_TRANSCRIBE_CACHE_DIR` で変更可能）へダウンロードし、`THIRD_PARTY_NOTICES.md` をあわせて保存します。ライセンス帰属表示（`sherpa-onnx` Apache-2.0、`SenseVoiceSmall 2024-07-17 int8` MIT / FunASR Model License v1.1、`pyannote-segmentation-3-0` MIT、`wespeaker_en_voxceleb_resnet34_LM` Apache-2.0 / CC BY 4.0、システム `ffmpeg`）は [`packages/transcribe/THIRD_PARTY_NOTICES.md`](../packages/transcribe/THIRD_PARTY_NOTICES.md) を参照してください。

ワークスペースを Git で管理している場合は、`production/<show-id>/episodes/<episode-key>/` 配下の大容量音声や作業下書き（例: `production/*/episodes/*/*.mp3`、`*.m4a`、`*.wav`、または `production/`）を `.gitignore` に追加することを検討してください。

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

ワークスペースへ移動し、番組を作成する前に読み取り専用の環境診断を実行します。

```sh
cd ~/podaerie-workspace
podaerie doctor
podaerie doctor --json
```

正常な環境でのテキスト出力例：

```text
PodAerie doctor — OK (5 passed)
Runtime: PodAerie CLI 0.7.2, Node.js v24.24.0 (requires >=22.23.0)
Profile: my-podcast (source: config)

[PASS] runtime: PodAerie CLI 0.7.2 on Node.js v24.24.0 (requires >=22.23.0).
[PASS] workspace_config: Workspace configuration is valid (profile: my-podcast).
[PASS] credentials: Required credentials are present for profile "my-podcast".
[PASS] management_api: Management API authenticated and compatible (protocol 4).
[PASS] r2_management_bucket: Management bucket listing (ListObjectsV2) succeeded (does not verify upload or write permission).

Note: cf is only required for deployment and Worker updates (podaerie setup), not day-to-day CLI operations.
Note: R2 bucket listing (ListObjectsV2) confirms read-only listing access only; it does not verify upload (PutObject), delete, or delivery-bucket permissions.
```

JSON 出力例（`podaerie doctor --json`）：

```json
{
  "version": 1,
  "command": "doctor",
  "data": {
    "runtime": {
      "cli_version": "0.7.2",
      "node_version": "v24.24.0",
      "required_node": ">=22.23.0",
      "supported": true
    },
    "workspace": {
      "initialized": true,
      "config_valid": true,
      "profile": "my-podcast",
      "profile_source": "config",
      "management_url_configured": true,
      "r2_configured": true
    },
    "credentials": {
      "file_status": "ok",
      "admin_token": { "present": true, "source": "profile" },
      "r2_access_key_id": { "present": true, "source": "profile" },
      "r2_secret_access_key": { "present": true, "source": "profile" }
    },
    "checks": [
      { "id": "runtime", "target": "runtime", "status": "pass", "summary": "PodAerie CLI 0.7.2 on Node.js v24.24.0 (requires >=22.23.0)." },
      { "id": "workspace_config", "target": ".podaerie/config.toml", "status": "pass", "summary": "Workspace configuration is valid (profile: my-podcast)." },
      { "id": "credentials", "target": "credentials", "status": "pass", "summary": "Required credentials are present for profile \"my-podcast\"." },
      { "id": "management_api", "target": "management_api", "status": "pass", "summary": "Management API authenticated and compatible (protocol 4)." },
      { "id": "r2_management_bucket", "target": "r2_management_bucket", "status": "pass", "summary": "Management bucket listing (ListObjectsV2) succeeded (does not verify upload or write permission)." }
    ],
    "notes": [
      "cf is only required for deployment and Worker updates (podaerie setup), not day-to-day CLI operations.",
      "R2 bucket listing (ListObjectsV2) confirms read-only listing access only; it does not verify upload (PutObject), delete, or delivery-bucket permissions."
    ]
  },
  "issues": [],
  "next_action": null,
  "exit_code": 0
}
```

### 終了コード・診断の制限・安全な対処

| 終了コード | 意味 |
| --- | --- |
| `0` | 必須のローカル設定・管理 API・R2 一覧取得チェックがすべて成功しました。 |
| `1` | 1 つ以上のチェックが失敗したか、前提条件不足のためスキップされました（独立して成功したチェックの結果は保持されます）。 |
| `2` | 不正なオプション指定などのコマンド引数エラー（リモート通信を行う前に終了します）。 |

- **診断の制限**：`podaerie doctor` は完全に読み取り専用です。ファイルの作成・変更や `cf` の起動、シークレットやオブジェクトキーの出力は一切行いません。R2 チェックは `ListObjectsV2`（`MaxKeys=1`）1 回のみで一覧取得権限のみを確認するため、成功してもアップロード（`PutObject`）・削除・配信バケットの権限は保証しません。
- **主なエラーコードと安全な確認手順**：
  - `workspace_not_initialized`：`.podaerie/config.toml` のあるワークスペースディレクトリへ移動するか、`podaerie init` / `podaerie setup` を実行します。
  - `r2_credentials_missing` / `admin_token_missing`：`podaerie auth list` で有効なプロファイルを確認します（名前付きプロファイルは他プロファイルやレガシー設定から鍵を借用しません）。空の `PODAERIE_*` 環境変数がないか確認し、`podaerie auth set <name>` で不足キーを設定します。
  - `management_auth_failed`（HTTP 401）：有効なプロファイルを確認し、`podaerie auth set admin_token` で管理者トークンを更新します。
  - `management_capabilities_missing`（HTTP 404）：`management_url` を確認してください。新規デプロイ直後の `workers.dev` ルートは Cloudflare の伝播完了まで 30〜60 秒ほど一時的に `404` を返すことがあります。
  - `management_protocol_mismatch`：CLI（`npm install -g @podaerie/cli@latest`）と Worker（`podaerie upgrade` / `podaerie setup --update`）のバージョンを揃えてください。
  - `worker_version_outdated` / `worker_version_unknown`（非致命的 `warning`、終了コード `0`）：`podaerie upgrade --check` を確認し、デプロイ用マシンで `podaerie upgrade`（または `podaerie setup --update`）を実行して `PodAerie-Worker-Version` を出力する一致バージョンへ更新してください。
  - `cli_version_outdated`（非致命的 `warning`、終了コード `0`）：`npm install -g @podaerie/cli@latest` でローカルの CLI を更新してください。
  - `r2_access_denied`：オブジェクトを変更せずに、R2 API トークンの対象バケット範囲と `management_bucket` への一覧・読み取り権限を確認します。

番組一覧の疎通もあわせて確認できます。

```sh
podaerie auth list --json
podaerie show list --json
```

新しい環境なら `"shows":[]`、`"issues":[]`、`"exit_code":0` が表示されます。

## PodAerie と Worker のアップデート

### 旧パッケージからの移行

旧版をグローバルにインストールしている場合、同じコマンド名が競合するため、最初の一回だけ次の順で移行します。

```sh
npm uninstall -g podaerie
npm install -g @podaerie/cli
podaerie --version
```

v0.8.0 からの移行にはワークスペースの再初期化、認証情報の再設定、Worker の更新は不要です。元に戻す場合は `npm uninstall -g @podaerie/cli` の後に `npm install -g podaerie@0.8.0` を実行します。

### 通常の更新

読み取り専用のチェック（`cf` 不要・ファイル変更なし）でローカル CLI、npm 最新版、デプロイ済み / 同梱 Worker のバージョン、任意のローカルツール（`cf`、`podaerie-transcribe`）の状態を確認します。

```sh
podaerie upgrade --check
podaerie upgrade --check --json
```

`podaerie upgrade --check` は `npm install` や `npx skills update` を自動実行せず、推奨される手動コマンドを順に提示します。オフライン時は `--skip-npm-check` を指定できます。

1. 新しいリリースがある場合は手動で CLI を更新します。
   ```sh
   npm install -g @podaerie/cli@latest
   podaerie --version
   ```
2. R2 バケット、シークレット、環境変数、独自ドメイン、ローカルの `credentials.toml` を保持したまま、新しい Worker をプレビューして再デプロイします（完了時に `.podaerie/installation.json` へ非秘密の `deployed_version` と `deployed_at` を記録します）。
   ```sh
   podaerie upgrade --workspace ~/podaerie-workspace --dry-run
   podaerie upgrade --workspace ~/podaerie-workspace
   ```
   `podaerie upgrade` は未解決の pending レシートや中断されたローカル復旧がある場合、ローカル CLI が npm 最新版より古い場合（`--skip-npm-check` でローカル同梱版のデプロイを明示可）、またはデプロイ済み Worker が CLI より新しい場合に安全に停止します。すでに一致している場合は何も変更せず終了コード `0` で終了します（強制再デプロイや独自ドメイン変更には `podaerie setup --update` を使用します）。`--dry-run` を確認済みの非対話 / JSON 実行では `--yes --json` を指定します。
3. 必要に応じて AI エージェント用スキル（`npx skills update`）や `@podaerie/transcribe`（`npm install -g @podaerie/transcribe@latest`）を更新します。

## 別のパソコンから管理する

日々の管理コマンド（`doctor`、`status`、`show`、`episode`、`pull`、`push`、`check`、`import` など）には `cf` は**不要**です。別のパソコンでは次の手順だけで管理できます。

1. Node.js `>=22.23.0`（`node -v`）を入れ、`npm install -g @podaerie/cli` を実行します。
2. ワークスペースの非秘密設定（`.podaerie/config.toml`）をコピーし、`~/.config/podaerie/credentials.toml`（または `podaerie auth set` / 環境変数 `PODAERIE_*`、詳細は[運用ガイド（英語）](operations.md#workspace-and-credentials)）に同じ環境の認証情報を設定します。
3. ワークスペース内で `podaerie doctor` を実行し、番組作成や `pull` の前に設定・認証情報・管理 API 互換性・R2 一覧アクセスを確認します。
4. `podaerie pull` を実行して編集用の TOML メタデータを取得します。

## 次のステップ

- すでに番組を配信している場合は、[既存のフィードを取り込んでください（英語）](migration-and-restore.md#prepare-a-podcast-from-another-host)（または[移行スキル](../skills/podaerie-migrate/SKILL.md)）。
- 新しい番組なら[初回公開ガイド](getting-started_ja.md)（または[オンボーディングスキル](../skills/podaerie-onboarding/SKILL.md)）へ進んでください。
- アーキテクチャ、Worker のバインディング、必要な権限、メール通知や外部フィード転送などのオプション機能は[デプロイと権限（英語）](deployment.md)を参照してください。
- 日常の更新、トラブル対応、復旧、バックアップは[運用ガイド（英語）](operations.md)を参照してください。
