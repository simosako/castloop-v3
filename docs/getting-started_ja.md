# 最初の番組とエピソードを公開する

[English](getting-started.md)

このガイドは**新しい番組を始める方**向けです。Castloop では番組を Show、各回を Episode と呼びます。すでに配信中の番組には、[既存のフィードの取り込み（英語）](migration-and-restore.md#prepare-a-podcast-from-another-host)を使ってください。Podcast アプリが各回を識別するための ID を引き継げます。

[インストール](installation_ja.md)を済ませ、ターミナルでワークスペース（`.castloop` があるフォルダー）に移動します。番組のウェブサイトの URL と、公開する権利のあるカバー画像と音源を用意してください。

以下の `<show-id>` と `<episode-id>` は、山括弧ごと Castloop が表示する ID に置き換えます。先頭の `s-` と `e-` も含めてください。ファイルのパスも手元のものに置き換え、空白を含む場合は引用符で囲みます。コマンドは一つずつ実行してください。

## 1. 番組を作成して公開の準備をする

ワークスペースで番組を作成します。

```sh
castloop show new
```

`s-abcdefgh` のような ID が表示され、`<show-id>/show.toml` が作成されます。テキストエディターで開き、生成された `schema_version` と `id` はそのままにして、以下の例を参考に番組情報を入力してください。

```toml
schema_version = 1
id = "s-abcdefgh"
publish = false
title = "My Podcast"
description = "Conversations about independent music."
website = "https://example.com/podcast"
language = "en"
author = "Alex Example"
artwork = "cover.png"
categories = [{ name = "Music" }]
explicit = false
timezone = "America/Los_Angeles"
type = "episodic"
```

`website` には番組の実際の HTTPS URL を、`timezone` には `Asia/Tokyo` や `America/Los_Angeles` などの IANA タイムゾーン名を指定します。番組情報とカバー画像が揃うまで `publish = false` のままにします。

カテゴリ名は[一覧](../packages/domain/src/apple-categories.json)から選びます。JPEG を使う場合は、この時点で `artwork = "cover.jpg"` に変更してください。データベースのスキーマが 4 でも、手元の TOML は `schema_version = 1` のままです。文法、項目名、値の型に誤りがある場合は修正してください。

番組情報を保存します。

```sh
castloop push --show <show-id>
```

**先に進む前に結果を確認してください。** 下書きが保存されても、カバー画像が未登録のため終了コード `2` が返ることがあります。下書きが受理され、指摘が画像の不足だけなら次に進めます。ほかのエラーは先に修正してください。

一辺 1400〜3000 ピクセルの正方形で、透過のない RGB の JPEG または PNG をアップロードします。

```sh
castloop show upload-cover <show-id> /path/to/cover.png
```

画像の形式は `artwork` の拡張子と揃えてください。手元のファイル名は異なっていても構いません。アップロードに成功したら番組を公開します。

```sh
castloop show publish <show-id>
```

これで番組が公開されます。各回はリスナーに聴いてもらう準備ができるまで下書きにしておけます。

## 2. エピソードを作成して音源を登録する

番組にエピソードを追加します。

```sh
castloop episode new <show-id>
```

`e-abcdefgh` のような ID が表示され、`<show-id>/<episode-id>/episode.toml` が作成されます。`schema_version`、`id`、`show_id` は変更せず、タイトルと説明文を入力してください。すぐに公開する場合は `published_at` の行をコメントのままにします。公開時に Castloop が日時を設定します。

```toml
schema_version = 1
id = "e-abcdefgh"
show_id = "s-abcdefgh"
publish = false
title = "Episode 1: Getting started"
description = "An introduction to the podcast and what to expect."
episode_type = "full"
```

まず下書きを保存します。

```sh
castloop push --show <show-id>
```

`Saved` とリビジョン番号が表示されたことを確認します。この段階では音源と公開日時が未登録のため、終了コード `2` が返ります。番組のタイムゾーンが自動で追記され、元のファイルが `.bak` として保存されることもあります。ほかに問題がなければ音源をアップロードします。MP3、音声のみの MP4 に収めた AAC（`.m4a`）、ADTS 形式の AAC（`.aac`）に対応し、元の音声データをそのまま配信します。

```sh
castloop episode upload-audio <show-id> <episode-id> /path/to/episode.mp3
```

`Audio accepted` と表示され、残る指摘が `published_at` だけなら、終了コードが `2` でも次に進めます。音源はまだ非公開です。次の操作で公開日時が決まります。

予約公開する場合は[手順 4](#4-次のエピソードを予約公開する)に進みます。すぐに公開する場合は、まず変更内容をプレビューします。

```sh
castloop episode publish <show-id> <episode-id> --dry-run
```

ID とプレビューの内容を確認してください。**次のコマンドを実行すると、その時点の日時でエピソードが公開されます。**

```sh
castloop episode publish <show-id> <episode-id>
```

## 3. フィードを確認して聴く

エピソードの詳細で `published` を確認します。配信チェックでは公開フィードと音源 1 件の一部を検査します。複数のエピソードがある場合は、今回公開した回も実際に再生してください。

```sh
castloop episode info <show-id> <episode-id>
castloop check --show <show-id> --delivery
```

インストール時に表示された配信用 Worker の URL を使います。フィードの URL は以下の形式です。

```text
https://<delivery-worker>.<workers-subdomain>.workers.dev/<show-id>/feed.xml
```

配信用 Worker 名、`workers.dev` サブドメイン、番組 ID を置き換えます。ブラウザーで開くと RSS の XML を確認できます。Podcast アプリの「URL で追加」「URL で登録」などの機能に貼り付けてみてください。フィード、カバー画像、公開済み音源には誰でもアクセスできます。

URL での登録は、そのアプリで聴くための操作です。番組を公開ディレクトリに掲載するには、掲載先ごとに別途フィードを登録してください。

公開に失敗したら `castloop check --show <show-id>` で原因を確認し、指摘された項目や不足ファイルを修正します。変更は保存されていても配信に失敗した場合は、再試行する前に[配信の復旧手順（英語）](operations.md#recover-a-failed-release)を確認してください。

## 4. 次のエピソードを予約公開する

新しい回なら手順 2 の音源登録までを繰り返し、`publish = false` のままにします。ID と未来の日時を指定してください。時差の指定を省くとエピソードのタイムゾーンが使われ、未設定なら番組の設定を引き継ぎます。まずプレビューで協定世界時（UTC）を確認します。

```sh
castloop episode schedule <show-id> <episode-id> --at 2030-01-03T10:00:00 --dry-run
```

内容に問題がなければ、予約を保存して結果を確認します。

```sh
castloop episode schedule <show-id> <episode-id> --at 2030-01-03T10:00:00
castloop episode list <show-id> --status scheduled --sort oldest --limit 5
castloop episode info <show-id> <episode-id>
```

日時の変更には新しい日時で `schedule` を再実行します。予約の取り消しには `castloop episode unpublish <show-id> <episode-id>` を使います。非公開の音源は残ります。

予約時刻は公開処理を開始できる最も早い時刻です。パソコンを閉じても処理は進みますが、番組の公開停止中や復旧処理による保留中は公開されません。`publishing` は処理中です。`published` になった後もアプリへの反映には時間がかかります。遅いと感じたら、予約を入れ直す前にフィードと `castloop check --show <show-id> --delivery` の結果を確認してください。

## エピソードごとに著者名やカバー画像を指定する

省略した項目には番組の設定が使われます。以下の ID は実際のものに置き換えてください。タイトルと著者名をまとめて変更し、続いてカバー画像を登録する例です。公開済みの回では、変更がすぐにリスナーに届くことがあります。画像は一辺 1400〜3000 ピクセルの正方形で、透過のない RGB の PNG または JPEG を使います。同じコマンドで差し替えもできます。

```sh
castloop episode info s-abcdefgh e-abcdefgh --json
castloop episode update s-abcdefgh e-abcdefgh --title "On tour" --author "Alex"
castloop episode upload-cover s-abcdefgh e-abcdefgh guest.png
```

番組の設定に戻すには、`episode update` に `--clear-author` または `--clear-artwork` を指定します。競合したら手元の編集を別に保存し、`pull` で取得した内容と比較してから再試行してください。[運用ガイド（英語）](operations.md#episode-credits-and-images)では更新前に競合を検知する方法を説明しています。

## 次に読むもの

- 次の回を追加するには `castloop episode new <show-id>` を実行します。
- 別のパソコンで番組情報を編集する前に `castloop pull --show <show-id>` を実行してください。
- 編集、音源の差し替え、公開停止、復旧、バックアップは[運用ガイド（英語）](operations.md)を参照してください。
- 番組をディレクトリに登録する前に[配信ドメインの選び方](delivery-domains_ja.md)を確認しましょう。
