# 最初の番組とエピソードを公開する

[English](getting-started.md)

このガイドは**新しい番組を始める方**向けです。PodAerie では番組を Show、各回を Episode と呼びます。すでに配信中の番組には、[既存のフィードの取り込み（英語）](migration-and-restore.md#prepare-a-podcast-from-another-host)を使ってください。Podcast アプリが各回を識別するための ID を引き継げます。

[インストール](installation_ja.md)を済ませ、ターミナルでワークスペース（`.podaerie` があるフォルダー）に移動します。番組のウェブサイトの URL と、公開する権利のあるカバー画像と音源を用意してください。以下のコマンドは `podaerie` の代わりに短縮エイリアス `podae` でも実行できます。

以下の `<show-id>` と `<episode-id>` は、山括弧ごと PodAerie が表示する ID に置き換えます。先頭の `s-` と `e-` も含めてください。ワークスペースに番組が 1 つだけのときは、Show / Episode コマンドで `<show-id>` を省略できます。ファイルのパスも手元のものに置き換え、空白を含む場合は引用符で囲みます。コマンドは一つずつ実行してください。

## 1. 番組を作成して公開の準備をする

ワークスペースで番組を作成し、カバー画像の登録までを非公開のまま 1 コマンドで行えます（フラグを省くと対話形式で入力できます）。

```sh
podaerie show create \
  --title "My Podcast" \
  --description "Conversations about independent music." \
  --website "https://example.com/podcast" \
  --language "ja" \
  --author "Alex Example" \
  --category "Music" \
  --explicit false \
  --timezone "Asia/Tokyo" \
  --cover /path/to/cover.png
```

`show create` は書き込み前にメタデータとカバー画像をローカル検証し、画像形式に問題があれば `magick` の変換コマンド例を表示します。`publish = false` のまま保存されるため、準備が整ったら番組を公開します。

```sh
podaerie show publish
```

これで番組が公開されます。各回はリスナーに聴いてもらう準備ができるまで下書きにしておけます。

### 手動で `show.toml` を編集する場合

TOML を直接編集する手順も引き続き使えます。

```sh
podaerie show new
```

`s-abcdefgh` のような ID が表示され、`<show-id>/show.toml` が作成されます。テキストエディターで開き、生成された `schema_version` と `id` はそのままにして、以下の例を参考に番組情報を入力してください。

```toml
schema_version = 1
id = "s-abcdefgh"
publish = false
title = "My Podcast"
description = "Conversations about independent music."
website = "https://example.com/podcast"
language = "ja"
author = "Alex Example"
artwork = "cover.png"
categories = [{ name = "Music" }]
explicit = false
timezone = "Asia/Tokyo"
type = "episodic"
```

`website` には番組の実際の HTTPS URL を、`timezone` には `Asia/Tokyo` や `America/Los_Angeles` などの IANA タイムゾーン名を指定します。番組情報とカバー画像が揃うまで `publish = false` のままにします。カテゴリ名は[一覧](../packages/domain/src/apple-categories.json)から選び、JPEG を使う場合は `artwork = "cover.jpg"` に変更します。データベースのスキーマが 4 でも、手元の TOML は `schema_version = 1` のままです。

```sh
podaerie push --show <show-id>
podaerie show upload-cover <show-id> /path/to/cover.png
podaerie show publish <show-id>
```

## 2. エピソードを作成して音源を登録する

エピソードの作成と音源（および任意の `--cover`）のアップロードを非公開のまま 1 コマンドで行えます。

```sh
podaerie episode create \
  --title "Episode 1: Getting started" \
  --description "An introduction to the podcast and what to expect." \
  --audio /path/to/episode.mp3
```

`episode create` は事前にメタデータと音源を検証し、必要なら `ffmpeg` の変換コマンド例を表示します。手動で `episode.toml` を編集する流れ（`podaerie episode new` -> 編集 -> `podaerie push` -> `podaerie episode upload-audio`）も利用できます。MP3、音声のみの MP4 に収めた AAC（`.m4a`）、ADTS 形式の AAC（`.aac`）に対応し、元の音声データをそのまま配信します。

予約公開する場合は[手順 4](#4-次のエピソードを予約公開する)に進みます。すぐに公開する場合は、まず変更内容をプレビューします（番組が 1 つのときは `<show-id>` を省略できます）。

```sh
podaerie episode publish <episode-id> --dry-run
```

ID とプレビューの内容を確認してください。**次のコマンドを実行すると、その時点の日時でエピソードが公開されます。**

```sh
podaerie episode publish <episode-id>
```

## 3. フィードを確認して聴く

エピソードの詳細で `published` を確認します。配信チェックでは公開フィードと音源 1 件の一部を検査し、そのまま登録できる `Feed URL` を表示します。複数のエピソードがある場合は、今回公開した回も実際に再生してください。

```sh
podaerie episode info <episode-id>
podaerie check --delivery
```

`podaerie check`、`podaerie show info`、`podaerie show publish` は `<delivery_base>/<show-id>/feed.xml` の `Feed URL` を表示します。ブラウザーで開くと RSS の XML を確認でき、Podcast アプリの「URL で追加」「URL で登録」などの機能に貼り付けて聴けます。フィード、カバー画像、公開済み音源には誰でもアクセスできます。

URL での登録は、そのアプリで聴くための操作です。番組を公開ディレクトリに掲載するには、掲載先ごとに別途フィードを登録してください。

公開に失敗したら `podaerie check --show <show-id>` で原因を確認し、指摘された項目や不足ファイルを修正します。変更は保存されていても配信に失敗した場合は、再試行する前に[配信の復旧手順（英語）](operations.md#recover-a-failed-release)を確認してください。

## 4. 次のエピソードを予約公開する

新しい回なら手順 2 の音源登録までを繰り返し、`publish = false` のままにします。ID と未来の日時を指定してください。時差の指定を省くとエピソードのタイムゾーンが使われ、未設定なら番組の設定を引き継ぎます。まずプレビューで協定世界時（UTC）を確認します。

```sh
podaerie episode schedule <show-id> <episode-id> --at 2030-01-03T10:00:00 --dry-run
```

内容に問題がなければ、予約を保存して結果を確認します。

```sh
podaerie episode schedule <show-id> <episode-id> --at 2030-01-03T10:00:00
podaerie episode list <show-id> --status scheduled --sort oldest --limit 5
podaerie episode info <show-id> <episode-id>
```

日時の変更には新しい日時で `schedule` を再実行します。予約の取り消しには `podaerie episode unpublish <show-id> <episode-id>` を使います。非公開の音源は残ります。

予約時刻は公開処理を開始できる最も早い時刻です。パソコンを閉じても処理は進みますが、番組の公開停止中や復旧処理による保留中は公開されません。`publishing` は処理中です。`published` になった後もアプリへの反映には時間がかかります。遅いと感じたら、予約を入れ直す前にフィードと `podaerie check --show <show-id> --delivery` の結果を確認してください。

## エピソードごとに著者名やカバー画像を指定する

省略した項目には番組の設定が使われます。以下の ID は実際のものに置き換えてください。タイトルと著者名をまとめて変更し、続いてカバー画像を登録する例です。公開済みの回では、変更がすぐにリスナーに届くことがあります。画像は一辺 1400〜3000 ピクセルの正方形で、透過のない RGB の PNG または JPEG を使います。同じコマンドで差し替えもできます。

```sh
podaerie episode info s-abcdefgh e-abcdefgh --json
podaerie episode update s-abcdefgh e-abcdefgh --title "On tour" --author "Alex"
podaerie episode upload-cover s-abcdefgh e-abcdefgh guest.png
```

番組の設定に戻すには、`episode update` に `--clear-author` または `--clear-artwork` を指定します。競合したら手元の編集を別に保存し、`pull` で取得した内容と比較してから再試行してください。[運用ガイド（英語）](operations.md#episode-credits-and-images)では更新前に競合を検知する方法を説明しています。

## AGENTS.md のカスタマイズ

`podaerie init` または `podaerie setup` での新規構築時に、`.podaerie/` と同じ階層に `AGENTS.md` がなければ作成されます。既存の `AGENTS.md` は自動で書き換えられません。既存の作業フォルダーでは、再初期化せずに以下の例をコピーするか、`production/<show-id>/GUIDE.md` と `podaerie-editorial` への案内行を既存の指示に追記してください。番組ごとの編集方針は `production/<show-id>/GUIDE.md`（必要に応じて `glossary.md` などのリンク先ファイル）にまとめられます。エージェントがファイルを読み込まない場合は、依頼時にスキル名を指定してください。スキルのインストールは任意です。

```markdown
# PodAerie administrator workspace

Install the CLI with `npm install -g @podaerie/cli`. When upgrading from the legacy package, first run `npm uninstall -g podaerie`.
Run `podaerie --help` here. In a configured workspace, use `podaerie show list` to inspect Shows without changing them.
Use the CLI for changes. Do not edit `.podaerie/` internals.

- Check `production/<show-id>/GUIDE.md` before editorial work when present; use `podaerie-editorial` to create or update it.
- Keep per-Episode drafts and optional transcripts under `production/<show-id>/episodes/<episode-key>/`; use `podaerie-produce` for BYO or consented local transcription and Episode drafting.
- Preview changes with `--dry-run` where supported.
- Obtain explicit administrator approval before publishing, scheduling or deleting content.
- Keep credentials out of chat, logs and version control.

## Optional skills

The administrator can install skills separately with `npx skills add simosako/podaerie`.

- `podaerie-setup` for Cloudflare deployment and Worker updates
- `podaerie-onboarding` for the first Show and Episode
- `podaerie-migrate` for RSS import and host transfer
- `podaerie` for routine operations, schedules and recovery
- `podaerie-editorial` for Show editorial guidance (`production/<show-id>/GUIDE.md`)
- `podaerie-produce` for Episode production drafts and optional local transcription (`production/<show-id>/episodes/<episode-key>/`)
```

## ワークスペースの .gitignore（プライベート Git リポジトリでのバックアップ）

`podaerie init` または `podaerie setup` での新規構築時には、`.podaerie/` や `AGENTS.md` と同じ階層に `.gitignore` もなければ作成されます。既存の `.gitignore` は自動で書き換えられません。ワークスペースを Git で管理・バックアップする場合は、必ず**プライベート**リポジトリを使ってください（`.podaerie/config.toml` や `.podaerie/installation.json` には秘密ではない Cloudflare のアカウント・URL 識別子が含まれ、`production/` 配下には未公開の下書きや文字起こしが入るためです）。

別のパソコンで作業を引き継ぐときは、プライベートリポジトリを `git clone` し、認証情報（`podaerie auth set`、`~/.config/podaerie/credentials.toml`、または `PODAERIE_*` 環境変数）を設定したうえで、`podaerie doctor` で接続を確認し、`podaerie pull` を実行して端末ローカルの `.podaerie/state.json` を初期化します。詳しくは[運用ガイドの Git バックアップと別端末セットアップ（英語）](operations.md#git-backup-and-second-machine-setup)を参照してください。

既存の作業フォルダーでは、以下のテンプレートを `.gitignore` にコピーして利用できます。

```gitignore
# PodAerie workspace .gitignore
# Recommended for a PRIVATE Git repository (.podaerie/config.toml and installation.json
# contain non-secret Cloudflare account/URL identifiers; drafts and transcripts may be unpublished).

# Machine-local PodAerie state, sync baseline, recovery journals, and import staging
.podaerie/state.json
.podaerie/pending/
.podaerie/abandoned/
.podaerie/reidentify.json
.podaerie/import/

# Defense-in-depth against accidentally placed credentials or secrets
# (PodAerie stores credentials outside the workspace in ~/.config/podaerie/credentials.toml)
credentials.toml
.env
.env.*
*.pem
*.key

# CLI backup and temporary files
*.bak
*.bak.*
*.tmp

# Local transcription temporary working directories (from --keep-temp)
podaerie-transcribe-*

# Large audio and artwork binaries (Cloudflare R2 stores published media; keep originals backed up separately)
*.mp3
*.m4a
*.wav
*.aac
*.ogg
*.opus
*.flac
*.aif
*.aiff
*.jpg
*.jpeg
*.png
*.webp
*.original

# Local ONNX model cache if placed inside the workspace
*.onnx
*.tar.bz2

# OS metadata
.DS_Store
Thumbs.db
```

## 次に読むもの

- 次の回を追加するには `podaerie episode create`（または `podaerie episode new <show-id>`）を実行します。
- 番組ごとの口調、表記、タイトル形式、配信曜日の目安などを `production/<show-id>/GUIDE.md` に整理するには、[編集ガイドスキル](../skills/podaerie-editorial/SKILL.md)を使えます。
- 各回の持ち込み文字起こし（BYO）や任意のローカル文字起こし（`@podaerie/transcribe`）、および下書き（`draft.md`）は `production/<show-id>/episodes/<episode-key>/` にまとめられます（[制作・文字起こしスキル](../skills/podaerie-produce/SKILL.md)）。自動生成される `.gitignore` は大容量の音源・画像や端末ローカルの `.podaerie/` 状態を除外しつつ、`GUIDE.md`、`draft.md`、文字起こしをプライベートリポジトリで追跡可能に保ちます（除外したい場合は `production/**/transcript.*` や `production/` を `.gitignore` に追記してください）。
- 別のパソコンではプライベートリポジトリを `git clone` し、認証情報を設定して `podaerie doctor` と `podaerie pull` を実行してからメタデータを編集してください。
- 編集、音源の差し替え、公開停止、復旧、バックアップは[運用ガイド（英語）](operations.md)を参照してください。
- 番組をディレクトリに登録する前に[配信ドメインの選び方](delivery-domains_ja.md)を確認しましょう。
