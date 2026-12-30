# Cloudflare に Castloop をインストールする

[English](installation.md)

自分の Cloudflare アカウントに Castloop をデプロイし、CLI の作業フォルダー（ワークスペース）を設定します。最初は `workers.dev` を使うので、独自ドメインは不要です。切り替えを検討中の方は[配信ドメインの選び方](delivery-domains_ja.md)をご覧ください。設定後は[初回公開ガイド](getting-started_ja.md)に沿って番組とエピソードを公開できます。

Castloop は開発中です。独立した Cloudflare のテスト環境でデプロイから公開までを確認しました。検証時の認証情報や認証方法の違いは[検証記録（英語）](verification.md)にまとめています。既存の番組で使う前にテスト環境でお試しください。

この手順では Worker と呼ばれるプログラムを 3 つ設置します。管理用 Worker が認証済みの変更を受け付け、非公開のコピー用 Worker がファイルを転送し、配信用 Worker がリスナーに番組を届けます。**リスナーに案内するのは配信用の URL だけです。** 管理用と配信用の URL、2 個のバケット名を控えておきましょう。

## 事前準備

以下を用意してください。

- Workers が利用でき、`workers.dev` サブドメインを登録済みで、R2 が有効な Cloudflare アカウント。Worker と R2 バケットを作成する権限が必要です。必要な課金設定や規約への同意はアカウント所有者が行ってください。無料枠を超えると料金が発生する場合があります。
- [Bun](https://bun.sh/)、Node.js（24.24.0 で検証）、Git、Python 3、curl、POSIX 系シェル。例では Bash を使います。Windows ネイティブ環境での導入は未検証です。
- MP3、M4A（AAC）、ADTS 形式の AAC のいずれかの音源と、一辺 1400〜3000 ピクセルの正方形で透過のない RGB の JPEG または PNG カバー画像。公開する権利のある素材を使ってください。
- R2 の S3 互換 API 用の認証情報を 2 組。バケット作成後に用意します。CLI 用には管理バケットのオブジェクト読み書き権限、コピー用には管理バケットの読み取りと配信バケットへの書き込み権限が必要です。[権限一覧（英語）](deployment.md#credential-and-permission-inventory)の最小権限での構成は検証が完了していません。

認証情報を Git に登録したり、コマンドの引数や共有端末に入力したりしないでください。この例では Git の管理対象外でアクセスを制限した `.local-test/install` に設定と秘密情報を保存します。管理者トークンと R2 の認証情報は安全な場所にバックアップしてください。

## クイックセットアップ（推奨）

自動セットアップスクリプト（`bun run setup`）を使うと、R2 バケット作成（`r2.dev` 無効検証＋7 日間の未完了マルチパート中止ルール設定）、最小権限の R2 S3 認証情報の自動発行、3 つの Worker の依存順序デプロイ、401/200 疎通検証、ローカル CLI ワークスペース初期化までを 1 コマンドで完了できます。

```sh
git clone --branch v0.5.0 https://github.com/simosako/castloop-v3.git
cd castloop-v3
bun install --frozen-lockfile
bun run build:cli
bunx cf auth login   # または CLOUDFLARE_API_TOKEN を設定
```

まず `--dry-run` で作成予定のリソースを確認します（Cloudflare・ローカルともに変更しません）。

```sh
bun run setup --prefix my-podcast --workspace ~/castloop-workspace --dry-run
```

複数の Cloudflare アカウントにアクセスできる場合は `--account-id <32桁のID>` も指定します。内容を確認したら実行します。

```sh
bun run setup --prefix my-podcast --workspace ~/castloop-workspace
```

- **独自配信ドメインの自動設定（任意）**: 初回作成時または `--update` 時に `--custom-domain <host>`（必要に応じ `--zone-id <id>`）を指定すると、DNS 衝突チェック（`DNS:Read`）、R2 独自ドメインの接続（最小 TLS 1.2）、Castloop 専用の単一キャッシュルール（`castloop_cache_<prefix>`）の作成・更新、ゾーン限定 `ZONE_PURGE_TOKEN` の管理用 Worker への設定までを自動で実行します。必要な Cloudflare 権限は[デプロイと権限（英語）](deployment.md#cloudflare-api-tokens)、運用上の違いは[配信ドメインの選び方](delivery-domains_ja.md)を参照してください。
  ```sh
  bun run setup --update --workspace ~/castloop-workspace --custom-domain podcasts.example.com --dry-run
  bun run setup --update --workspace ~/castloop-workspace --custom-domain podcasts.example.com
  ```
  既存の番組は引き続き `workers.dev` で配信されます。エピソードを 1 件以上公開した後、`castloop delivery migrate --to https://podcasts.example.com` と `castloop check --delivery` で番組ごとに切り替えます。
- **手動 R2 キーのフォールバック**: 使用中の Cloudflare 認証情報にアカウント API トークン作成権限がない場合（またはダッシュボードで手動作成したキーを使いたい場合）は、`--manual-r2-keys` を指定してください（`workers.dev` のみの構成では権限エラー時に自動でフォールバックします）。環境変数または端末の非表示プロンプトから入力できます。
- **認証情報の上書き保護**: `~/.config/castloop/credentials.toml`（権限 `0600`）に `[profiles.<prefix>]` 単位で保存され、同じプロファイルの認証情報がある場合は確認または `--force` なしに上書きしません。
- **Worker のアップデート**: ソース更新後にバケットやシークレットを保持したまま 3 つの Worker だけを再デプロイできます。
  ```sh
  bun run setup --update --workspace ~/castloop-workspace --dry-run
  bun run setup --update --workspace ~/castloop-workspace
  ```

完了すると管理 URL・配信ベース URL・フィード URL 形式（`<delivery-base>/<show-id>/feed.xml`）が表示されます。新規作成した `workers.dev` ルートは Cloudflare のエッジ伝播完了まで 30〜60 秒ほど一時的に HTTP `404` を返すことがあるため、直後の `castloop show list` や `castloop check --delivery` が `404` になった場合は少し待って再試行してください。そのまま[初回公開ガイド](getting-started_ja.md)または[オンボーディングスキル](../skills/castloop-onboarding/SKILL.md)・[移行スキル](../skills/castloop-migrate/SKILL.md)へ進んでください。

Wrangler で 1 ステップずつ手動構築したい場合は、以下の手動手順と[デプロイと権限（英語）](deployment.md)を参照してください。

## Wrangler を使った手動インストール

### 1. ソースを取得し、名前を決める

CLI と 3 つの Worker はすべて v0.5.0 タグのものを使います。手順 1〜5 は同じ Bash セッションで進めます。ソースを保管したいフォルダーから始め、コマンドが失敗したらそこで止めてください。CLI のバージョン表示が `0.5.0` であることを確認します。

```sh
git clone --branch v0.5.0 https://github.com/simosako/castloop-v3.git
cd castloop-v3
bun install --frozen-lockfile
bun run build:cli
./dist/castloop --version  # 0.5.0
export CASTLOOP_REPO="$PWD"
```

Wrangler は Bun でインストールしたデプロイ用ツールです。ログインして、表示されたアカウント ID が R2 を有効にしたアカウントのものか確認します。

```sh
bunx wrangler login
bunx wrangler whoami
```

代わりに手元のパソコンで `CLOUDFLARE_ACCOUNT_ID` と `CLOUDFLARE_API_TOKEN` を設定する方法もあります。[Cloudflare API トークンの権限（英語）](deployment.md#cloudflare-api-tokens)をご確認ください。同じトークンで外部へのフィード転送も管理できます。独自ドメインで配信する場合は管理用 Worker に別途 `ZONE_PURGE_TOKEN` を設定します。`workers.dev` だけで配信する場合はゾーン権限もキャッシュ削除用トークンも不要です。Castloop の管理者トークンと R2 の S3 互換 API 用の認証情報は別に用意します。

**この環境専用の新しい名前**を選んでください。Worker 名はアカウント内で重複しないものを、バケット名は R2 の命名規則に沿ったものを使います。既存の Worker やバケットの名前を使うと、稼働中の Worker を上書きするおそれがあります。以下の例をアカウント ID とサブドメインも含めて置き換えます。

```sh
export CLOUDFLARE_ACCOUNT_ID="your-32-character-account-id"
export CASTLOOP_MANAGEMENT_WORKER="my-castloop-management"
export CASTLOOP_DELIVERY_WORKER="my-castloop-delivery"
export CASTLOOP_COPIER_WORKER="my-castloop-copier"
export CASTLOOP_MANAGEMENT_BUCKET="my-castloop-management"
export CASTLOOP_DELIVERY_BUCKET="my-castloop-delivery"
export CASTLOOP_WORKERS_SUBDOMAIN="your-workers-subdomain"
```

配信先が `my-castloop-delivery.alex.workers.dev` ならサブドメイン欄には `alex` だけを指定します。URL は `https://<worker-name>.<workers-subdomain>.workers.dev` の形式です。番組の運用中は配信 URL を維持してください。

### 2. 非公開の R2 バケットと認証情報を作る

```sh
bunx wrangler r2 bucket create "$CASTLOOP_MANAGEMENT_BUCKET"
bunx wrangler r2 bucket create "$CASTLOOP_DELIVERY_BUCKET"
```

どちらのバケットも `r2.dev` による公開は無効のままにします。管理バケットには非公開の原本を保存します。配信バケットには公開するファイルだけをコピーし、配信用 Worker を通じて公開します。

管理バケットの [R2 ライフサイクルルール](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)を確認します。

```sh
bunx wrangler r2 bucket lifecycle list "$CASTLOOP_MANAGEMENT_BUCKET"
```

すべてのプレフィックスを対象に、未完了のマルチパートアップロードを 7 日以内に中止する有効なルールがなければ、以下のコマンドで追加します。

```sh
bunx wrangler r2 bucket lifecycle add "$CASTLOOP_MANAGEMENT_BUCKET" castloop-abort-incomplete --abort-multipart-days 7
```

確認画面で、すべてのプレフィックスへの適用を承認します。新しいバケットに最初から 7 日間のルールがある場合は追加不要です。

**アップロード済みのファイルを期限切れにするルールは追加しないでください。** 番組の原本を保持するためです。Cloudflare ダッシュボードで[権限一覧（英語）](deployment.md#credential-and-permission-inventory)を参照し、R2 の S3 互換 API 用の認証情報を 2 組作成します。アクセスキー ID とシークレットアクセスキーをそれぞれ安全に保管してください。Wrangler 用の API トークンとは別のものです。

2 組のキーを **CLI 用**と**コピー用**に区別しておきます。手順 4 ではコピー用、手順 5 では CLI 用を使います。ダッシュボードでコピー用の両バケットに同じ権限しか選べない場合は、[付与される権限の範囲（英語）](deployment.md#credential-and-permission-inventory)を確認してから選択してください。

### 3. Worker の設定を用意する

管理用と配信用の Worker は互いを参照します。初回は HTTP 404 を返す仮の Worker を 2 つ作り、コピー用 Worker を設置した後で本来のプログラムに置き換えます。次のコマンドはリポジトリのテンプレートを変更せず、`.local-test/install` に設定ファイルを作成します。

```sh
mkdir -p .local-test/install
chmod 700 .local-test/install
python3 - <<'PY'
import json
import os
from pathlib import Path

root = Path.cwd()
out = root / '.local-test/install'
env = os.environ
names = {kind: env['CASTLOOP_' + kind.upper() + '_WORKER']
         for kind in ('management', 'delivery', 'copier')}
mgmt = env['CASTLOOP_MANAGEMENT_BUCKET']
delivery = env['CASTLOOP_DELIVERY_BUCKET']
account = env['CLOUDFLARE_ACCOUNT_ID']
origin = f"https://{names['delivery']}.{env['CASTLOOP_WORKERS_SUBDOMAIN']}.workers.dev"

placeholder = out / 'placeholder.mjs'
placeholder.write_text("export default { fetch() { return new Response('Not found', { status: 404 }); } };\n")
for kind in ('management', 'delivery'):
    config = {'name': names[kind], 'main': str(placeholder),
              'compatibility_date': '2026-11-04', 'workers_dev': False, 'preview_urls': False}
    (out / f'{kind}-placeholder.json').write_text(json.dumps(config, indent=2))

sources = {'management': 'packages/worker/wrangler.jsonc',
           'copier': 'packages/worker/wrangler.copier.jsonc',
           'delivery': 'packages/delivery/wrangler.jsonc'}
for kind, source in sources.items():
    source_path = root / source
    config = json.loads(source_path.read_text())
    config.pop('$schema', None)
    config['name'] = names[kind]
    config['main'] = str((source_path.parent / config['main']).resolve())
    config['workers_dev'] = kind != 'copier'
    config['preview_urls'] = False
    for service in config.get('services', []):
        service['service'] = names[{'castloop-management': 'management',
                                    'castloop-delivery': 'delivery',
                                    'castloop-copier': 'copier'}[service['service']]]
    for binding in config.get('r2_buckets', []):
        binding['bucket_name'] = {'castloop-management': mgmt,
                                  'castloop-delivery': delivery}[binding['bucket_name']]
    if kind in ('management', 'copier'):
        config['vars'].update(R2_ACCOUNT_ID=account, R2_MANAGEMENT_BUCKET=mgmt,
                              R2_DELIVERY_BUCKET=delivery)
    if kind == 'management':
        config['vars']['DELIVERY_BASE'] = origin
    (out / f'{kind}.json').write_text(json.dumps(config, indent=2))
print('Prepared configurations for:', ', '.join(names.values()))
print('Delivery origin:', origin)
PY
```

表示された名前と配信元 URL、生成されたファイルを確認してください。プログラムのパスは絶対パスなので、ソースの保管場所を移動したら設定を再生成してください。メール通知と独自ドメインはまだ設定されません。追加する場合は[デプロイガイド（英語）](deployment.md)を参照してください。

### 4. Worker の秘密情報を用意してデプロイする

次のコマンドで Castloop の管理者トークンをランダムに生成します。入力を求められたら、**コピー用**の R2 アクセスキー ID とシークレットアクセスキーを入力してください。値を画面に表示せず、アクセスを制限した Wrangler 用 JSON ファイルを作成します。同名のファイルがあれば上書きせずに終了します。

```sh
python3 - <<'PY'
import getpass
import json
import os
import secrets
from pathlib import Path

out = Path('.local-test/install')
key = getpass.getpass('Copier R2 access key ID: ')
secret = getpass.getpass('Copier R2 secret access key: ')
if not key or not secret:
    raise SystemExit('Both copier credentials are required')
files = {
    'management-secrets.json': {'ADMIN_TOKEN': secrets.token_urlsafe(48)},
    'copier-secrets.json': {'CASTLOOP_WORKER_R2_ACCESS_KEY_ID': key,
                            'CASTLOOP_WORKER_R2_SECRET_ACCESS_KEY': secret},
}
if any((out / name).exists() for name in files):
    raise SystemExit('Secret file exists; preserve it and resolve this before continuing')
for name, values in files.items():
    fd = os.open(out / name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as file:
        json.dump(values, file)
print('Prepared protected secret files.')
PY
```

**初回のデプロイ時だけ実行してください。** リポジトリのルートで、上から一つずつ実行します。最初の 2 行は同名の Worker があれば仮の Worker で上書きします。

```sh
bunx wrangler deploy -c .local-test/install/management-placeholder.json
bunx wrangler deploy -c .local-test/install/delivery-placeholder.json
bunx wrangler deploy -c .local-test/install/copier.json --secrets-file .local-test/install/copier-secrets.json
bunx wrangler deploy -c .local-test/install/management.json --secrets-file .local-test/install/management-secrets.json
bunx wrangler deploy -c .local-test/install/delivery.json
```

Wrangler に表示された名前と URL が想定どおりか確認します。コピー用 Worker に公開の `workers.dev` URL はありません。管理用の URL には管理者トークンが必要で、配信用の URL は公開されます。失敗したら原因を修正し、失敗したコマンドから再開してください。稼働中の環境に仮の Worker を再デプロイしないでください。

認証情報なしのリクエストを管理用 Worker が拒否するか確認します。ここでは HTTP `401` が正常です。

```sh
curl -i "https://${CASTLOOP_MANAGEMENT_WORKER}.${CASTLOOP_WORKERS_SUBDOMAIN}.workers.dev/v1/shows"
```

生成された設定ファイルを保管し、秘密情報ファイルを安全にバックアップしてください。Wrangler でデプロイするとダッシュボードの設定を上書きする場合があります。更新前にバインディングと変数を確認し、これらのファイルはコミットしないでください。更新時の動作やメール設定は[デプロイガイド（英語）](deployment.md)を参照してください。

### 5. CLI のワークスペースを設定する

番組情報を保存する新しいフォルダーを選びます。`castloop-workspace` がすでにある場合は、最初の 2 行で別の名前に変更してください。[RSS の取り込み（英語）](migration-and-restore.md#register-and-publish)を手元で済ませている場合は、そのフォルダーに移動し、`export PATH` の行から始めます。手順 1 の環境変数は同じシェルで引き続き使います。

```sh
mkdir "$HOME/castloop-workspace"
cd "$HOME/castloop-workspace"
export PATH="$CASTLOOP_REPO/dist:$PATH"
castloop init
castloop config set management_url "https://${CASTLOOP_MANAGEMENT_WORKER}.${CASTLOOP_WORKERS_SUBDOMAIN}.workers.dev"
castloop config set account_id "$CLOUDFLARE_ACCOUNT_ID"
castloop config set management_bucket "$CASTLOOP_MANAGEMENT_BUCKET"
castloop config set delivery_bucket "$CASTLOOP_DELIVERY_BUCKET"
```

**認証情報の保存前に確認してください。** `auth set` は同じユーザーの各ワークスペースで共有するファイルに書き込みます。ほかの環境も管理している場合は既存のキーを保護し、新しい認証情報には[環境変数（英語）](operations.md#workspace-and-credentials)を使ってください。

保護したファイルから管理者トークンを読み込みます。続いて、入力を求められたら **CLI 用**の R2 認証情報を入力します。

```sh
export CASTLOOP_ADMIN_TOKEN="$(python3 -c 'import json, os; print(json.load(open(os.path.join(os.environ["CASTLOOP_REPO"], ".local-test/install/management-secrets.json")))["ADMIN_TOKEN"])')"
castloop auth set r2_access_key_id
castloop auth set r2_secret_access_key
```

`castloop auth set admin_token` で同じ管理者トークンを対話形式で保存することもできます。`auth set` で入力した認証情報はワークスペースの外にある `$XDG_CONFIG_HOME/castloop/credentials.toml` に保存されます。`XDG_CONFIG_HOME` が未設定なら `~/.config/castloop/credentials.toml` です。環境変数を使う方法は[運用ガイド（英語）](operations.md#workspace-and-credentials)を参照してください。

### 6. 接続を確認する

```sh
castloop show list --json
```

新しい環境なら `"shows":[]`、`"issues":[]`、`"exit_code":0` が表示されます。ここで確認できるのは管理用 Worker への接続です。CLI の R2 認証情報は初回アップロード時に確認できます。HTTP 401 が返ったら、管理用 URL と管理者トークンが同じ環境のものか確認してください。

#### ターミナルを開き直したとき

次の例のソースの保管場所とワークスペース名を実際のものに置き換えます。管理者トークンを `auth set` で保存済みなら最後の `export` は省略します。保存していない場合は毎回読み込みます。

```sh
export CASTLOOP_REPO="$HOME/castloop-v3"
export PATH="$CASTLOOP_REPO/dist:$PATH"
cd "$HOME/castloop-workspace"
export CASTLOOP_ADMIN_TOKEN="$(python3 -c 'import json, os; print(json.load(open(os.path.join(os.environ["CASTLOOP_REPO"], ".local-test/install/management-secrets.json")))["ADMIN_TOKEN"])')"
castloop show list
```

#### 番組を公開する

すでに番組を配信している場合は、別のフォルダーで[既存のフィードを取り込んでください（英語）](migration-and-restore.md#prepare-a-podcast-from-another-host)。新しい番組なら[初回公開ガイド](getting-started_ja.md)に進み、番組の作成、カバー画像の登録、エピソードの公開、Podcast アプリへのフィード追加を行います。更新、トラブル対応、復旧、バックアップについては[運用ガイド（英語）](operations.md)を参照してください。
