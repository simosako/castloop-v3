# Podcast の配信ドメインを選ぶ

[English](delivery-domains.md)

**独自ドメインがなくても、`workers.dev` で番組を公開・運用できます。** 番組や各回の編集、予約公開、著者名やカバー画像の設定、RSS の取り込み、MP3・AAC の再生、公開停止はどちらでも利用できます。違いは、リスナーに案内する URL、ファイルの配信経路、管理者が行う Cloudflare の設定です。

- **試用や個人の番組**なら、まずは `workers.dev` で始められます。ドメインを管理せずに公開から再生まで試せます。
- **長く配信する番組**なら、`podcasts.example.com` のように自分で管理できるアドレスを検討しましょう。最初から独自ドメインの URL を案内したい場合は、最初のエピソードを公開した後、番組をディレクトリに登録する前に切り替えます。

Cloudflare は[本番用の Worker にはルートまたは独自ドメインの利用を推奨](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)しています。PodAerie で配信先を切り替える場合は、[R2 の独自ドメイン](https://developers.cloudflare.com/r2/buckets/public-buckets/)を使います。管理用 URL は変わりません。

## リスナーや管理者にとって何が変わるか

| 比較項目 | 標準の `workers.dev` | 配信用の独自ドメイン |
| --- | --- | --- |
| フィード URL の例 | `https://delivery.alex.workers.dev/s-abcdefgh/feed.xml` | `https://podcasts.example.com/s-abcdefgh/feed.xml` |
| フィード・画像・音源の配信 | 配信用 Worker が Workers Cache を使い、公開対象のファイルを R2 から配信します。 | 独自ドメインへのリクエストには、Cloudflare の CDN を通じて配信バケットから直接応答します。旧 URL へのアクセスは引き続き配信用 Worker が処理します。 |
| キャッシュ管理 | PodAerie が配信用 Worker 経由でキャッシュを削除します。ゾーン用のトークンは不要です。 | RSS・画像・音源のキャッシュルールを設定します。管理用 Worker にゾーン ID と Cache Purge 権限のトークンが必要です。 |
| フィードの自動取得 | Cloudflare が[ブラウザー整合性チェック](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)を管理します。一部の自動リクエストは Worker に届く前に拒否されることがあります。 | 自分のゾーンのルールが適用されます。セキュリティ設定を変えたら、Podcast アプリや RSS リーダーで動作を確認してください。 |
| 他社サービスへの移転 | 配信用 Worker がフィードを転送します。ゾーンの転送ルールは不要です。 | CLI が独自ドメインのフィード用に Single Redirect も管理します。ルールの空き枠を 1 件確保し、[転送用の権限（英語）](deployment.md#optional-outgoing-feed-redirects)を設定してください。 |

どちらでも音源のダウンロードや再生位置の変更ができます。音源の差し替えや公開停止がアプリやキャッシュに反映されるまでには時間がかかる場合があります。[再生とキャッシュの検証記録（英語）](verification.md#publication-and-listener-experience)も参照してください。

**独自ドメインの接続は配信バケット全体に影響します。** 番組ごとにフィードの URL を切り替える前でも、同じバケットにある他の番組のファイルに、パスを指定してアクセスできるようになります。非公開の原本は管理バケットに保管してください。どちらのバケットでも `r2.dev` は無効のままにします。

## 番組ごとに独自ドメインに切り替える

1. [インストール](installation_ja.md)を済ませ、`workers.dev` で[エピソードを 1 件以上公開](getting-started_ja.md)します。新しい配信先の動作確認に公開済みの音源を使います（初回の `podaerie setup` に `--custom-domain podcasts.example.com` を付けて最初からインフラを用意しておくこともできます）。
2. `podaerie setup` で R2 独自ドメイン、単一キャッシュルール、`ZONE_PURGE_TOKEN`、および管理用・配信用 Worker の設定を自動構築します（必要な Cloudflare 権限は[デプロイと権限（英語）](deployment.md#cloudflare-api-tokens)を参照）。

```sh
podaerie setup --update --workspace ~/podaerie-workspace --custom-domain podcasts.example.com --dry-run
podaerie setup --update --workspace ~/podaerie-workspace --custom-domain podcasts.example.com
```

   1 つの環境に設定できる配信用の独自ホスト名は 1 つです。同じホスト名での再実行は冪等です（設定済みドメインの変更・解除は安全のためブロックされます）。どの番組のフィードにそのアドレスを使うかは番組ごとに選べます。手動で設定する場合は[独自ドメインの設定（英語）](deployment.md#optional-services)を参照してください。
3. [ドメイン移行手順（英語）](migration-and-restore.md#custom-domain-migration)に沿ってホスト名を自分のものに置き換えます（複数番組がある場合は `<show-id>` も指定）。切り替え先を確認してから承認してください。

```sh
podaerie delivery migrate --to https://podcasts.example.com
podaerie check --delivery
```

切り替え後はフィード内の URL が新しくなり、各回の識別子（GUID）は維持されます。元の `workers.dev` のフィード・画像・音源の URL は HTTP 301 で新しい URL に転送されます。**配信用 Worker は稼働させたままにしてください。** Podcast アプリで新しいフィードを確認し、旧 URL からもアクセスできるか試しましょう。元に戻す場合も、アプリが転送先を記憶している間は独自ドメインを維持してください。

**他社サービスへ移転する場合**は[フィード転送（英語）](migration-and-restore.md#move-to-another-podcast-host)を使います。どちらの配信方式でも `podaerie show redirect` を実行すると、フィードを新しい配信先へ転送し、既存の音源と画像は引き続き配信します。転送を取り消すか旧 URL を廃止するまで、番組の編集は停止されます。
