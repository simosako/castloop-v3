# 最初のShowとEpisodeを公開する

[English](getting-started.md)

このガイドは、[インストール手順](installation_ja.md)に従ってCastloopをデプロイし、CLIワークスペースと認証情報の設定を終えた後から始まります。Showを作成し、Episodeを公開して、Podcastアプリでフィードを開くまでを説明します。`<show-id>` や `/path/to/file` のようなプレースホルダーは、自分の値に置き換えてください。

すでに他のサービスで配信している場合は、[移行手順（英語）](migration-and-restore.md)に従うと、既存のEpisodeのGUIDを維持できます。

## 1. Showを作成する

CastloopのワークスペースでShowを作成します。

```sh
castloop show new
```

`s-abcdefgh` のようなIDが表示され、`<show-id>/show.toml` が作成されます。ファイルをエディターで開き、生成された `schema_version` と `id` は維持して、公開情報を入力します。例：

```toml
schema_version = 1
id = "s-abcdefgh"
publish = false
title = "わたしのPodcast"
description = "インディーズ音楽について話します。"
website = "https://example.com/podcast"
language = "ja"
author = "山田花子"
artwork = "cover.jpg"
categories = [{ name = "Music" }]
explicit = false
timezone = "Asia/Tokyo"
type = "episodic"
```

`website` にはPodcastに対応する実在のHTTPSウェブサイトを指定します。`timezone` は `Asia/Tokyo` や `America/Los_Angeles` のようなIANAタイムゾーン名を指定してください。TOMLとカバー画像を準備する間は `publish = false` のままにします。Castloopのスキーマにない項目、TOMLの構文エラー、型の違う値があるとpushは中止されます。

ShowのTOMLをpushします。

```sh
castloop push --show <show-id>
```

ドラフトはShowのSQLiteに保存されます。次に編集する前に `castloop pull --show <show-id>` を実行しましょう。保存した値からTOMLを生成するため、コメントや項目順は保持されません。ハッシュの競合が起きたら再度pullし、手元に `.bak` があれば取得したファイルと比較してから変更を反映します。音源や画像はダウンロードされません。

まだカバー画像をアップロードしていないため、公開に必要な項目が不足しているという検証メッセージが表示される場合があります。この段階では想定どおりです。1辺あたり1400〜3000ピクセルで、透過なしの正方形RGB JPEGまたはPNG画像をアップロードします。

```sh
castloop show upload-cover <show-id> /path/to/cover.jpg
```

ローカル画像の拡張子は `show.toml` の `artwork` ファイル名（`.jpg` または `.png`）と一致させてください。次に `show.toml` の `publish = true` に変更し、再度pushします。

```sh
castloop push --show <show-id>
```

Showのメタデータとカバー画像の検証が通り、配信が完了するとEpisodeを公開できる状態になります。

## 2. Episodeを作成し、音源を追加する

ShowにEpisodeを作成します。

```sh
castloop episode new <show-id>
```

`e-abcdefgh` のようなEpisode IDが表示され、`<show-id>/<episode-id>/episode.toml` が作成されます。ファイルを編集し、生成された `schema_version`、`id`、`show_id` は維持します。タイトル、説明、公開日時を入力してください。すぐに公開する場合は、過去のTOMLローカル日時を指定します。オフセットを指定しない日時はShowのタイムゾーンで解釈されます。

```toml
schema_version = 1
id = "e-abcdefgh"
show_id = "s-abcdefgh"
publish = false
title = "第1回：はじめまして"
description = "番組の紹介と、これから取り上げる内容について話します。"
published_at = 2025-01-01T12:00:00
episode_type = "full"
```

EpisodeのTOMLをpushしてから音源をアップロードします。例ではMP3を使います。音声のみのMP4（AAC、`.m4a`）とADTS形式のAAC（`.aac`）にも対応しています。Castloopは音源の内容を確認し、元のファイルをそのまま配信します。

```sh
castloop push --show <show-id>
castloop episode upload-audio <show-id> <episode-id> /path/to/episode.mp3
```

最初のpushでは音源がないというメッセージが表示され、終了コード `2` になることがあります。正しい形式のEpisode TOMLはドラフトとして保存されますが、Episodeはまだ公開されません。アップロードが成功したら `episode.toml` の `publish = true` に変更し、もう一度pushします。

```sh
castloop push --show <show-id>
```

Castloopは公開前にShow、Episode、音源を検証します。メタデータが不正または不足しているEpisodeはフィードに含まれず、音源も公開されません。未来の `published_at` を指定すると自動的に予約され、指定時刻から1〜2分ほど遅れて公開される場合があります。

## 3. フィードを確認して聴く

公開状態を確認し、公開フィードと音源へのアクセスを検査します。

```sh
castloop check --show <show-id> --delivery
```

インストール時に表示された配信用WorkerのURLを確認します。フィードURLは次の形式です。

```text
https://<delivery-worker>.<workers-subdomain>.workers.dev/<show-id>/feed.xml
```

プレースホルダーを、自分の環境のWorker名、`workers.dev` サブドメイン、Show IDに置き換えます。URLをブラウザーで開いてRSS XMLを確認するか、Podcastアプリの「URLで追加」「URLで登録」などの機能に貼り付けてください。フィード、カバー画像、公開済み音源は誰でもアクセスできます。

検証エラーが表示されたら、対象の項目やファイルを確認し、TOMLを修正するか不足ファイルを追加して `castloop push --show <show-id>` を再実行します。配信が保留または失敗している場合は `castloop check --show <show-id>` を確認し、[運用ガイド（英語）](operations.md)の復旧手順に従ってください。

## 4. 次のEpisodeを予約する

手順2を繰り返し、音源をアップロードしたところで止めます。今回は `publish = false` のまま、CLIから予約します。IDと日時を置き換えてください。オフセットを省くとEpisodeのタイムゾーンを使い、未設定ならShowの設定を引き継ぎます。最初のコマンドはプレビューです。表示されたUTC日時を確認してから2行目を実行してください。

```sh
castloop episode schedule <show-id> <episode-id> --at 2030-01-03T10:00:00 --dry-run
castloop episode schedule <show-id> <episode-id> --at 2030-01-03T10:00:00
castloop episode list <show-id> --status scheduled --sort oldest --limit 5
castloop episode info <show-id> <episode-id>
```

予約を変更するときは新しい日時で再度 `schedule` を実行します。取り消すときだけ `castloop episode unpublish <show-id> <episode-id>` を実行します。管理用の音源は残ります。

予約時刻は公開処理を開始できる最も早い時刻です。PCを閉じても処理は進みます。Showの公開停止中や復元保留中は配信されません。`publishing` の間は処理中です。`published` になってもアプリの更新には時間がかかります。遅い場合は予約を入れ直す前に `castloop check --show <show-id> --delivery` とフィードを確認してください。

## Episodeごとに著者名とカバー画像を指定する

指定がなければShowの著者名とカバー画像を使います。以下のIDは実際のものに置き換えてください。2行目でタイトルと著者名をまとめて変更し、3行目で画像を登録します。画像は一辺1400〜3000ピクセルの正方形で、透過のないRGB形式のPNGまたはJPEGを用意してください。差し替えも同じコマンドで行えます。

```sh
castloop episode info s-abcdefgh e-abcdefgh --json
castloop episode update s-abcdefgh e-abcdefgh --title "On tour" --author "Alex"
castloop episode upload-cover s-abcdefgh e-abcdefgh guest.png
```

Showの設定に戻すには、`episode update` に `--clear-author` または `--clear-artwork` を指定します。競合したら手元の編集を保存し、`castloop pull` で最新の内容を取得して差分を確認してからやり直してください。[操作ガイド（英語）](operations.md#episode-credits-and-images)では更新前に変更を検知する方法も説明しています。RSSからの移行時は `castloop check --local --json` で個別の指摘と件数を取得できます。

## 次に読むもの

- `castloop episode new <show-id>` で次のEpisodeを追加できます。
- 別のコンピューターでメタデータを編集する前に `castloop pull --show <show-id>` を実行してください。
- 編集、音源差し替え、Episodeの公開停止、復旧、バックアップについては[運用ガイド（英語）](operations.md)を参照してください。
- 独自ドメインを使う場合は[独自ドメインへの移行ガイド（英語）](migration-and-restore.md)を参照してください。
