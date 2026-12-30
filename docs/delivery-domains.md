# Choosing a podcast delivery domain

[日本語](delivery-domains_ja.md)

**You can publish and run a podcast on `workers.dev`.** Both options support the same Show and Episode editing, scheduled releases, credits, artwork, RSS import, MP3 and AAC playback, and withdrawal. The choice changes the URLs listeners use, how requests reach your files and which Cloudflare settings you manage.

- **For a trial or personal Show**, start with `workers.dev`. You can publish and listen without managing a domain.
- **For a long-running public Show**, consider a hostname you control, such as `podcasts.example.com`. If you want to share that address from day one, switch after publishing your first Episode and before submitting the feed to directories.

Cloudflare [recommends a route or custom domain for production Workers](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/). PodAerie’s custom delivery option uses an [R2 custom domain](https://developers.cloudflare.com/r2/buckets/public-buckets/). The management URL stays the same.

## What changes for listeners and administrators?

| Comparison | Default `workers.dev` | Custom delivery domain |
| --- | --- | --- |
| Example feed | `https://delivery.alex.workers.dev/s-abcdefgh/feed.xml` | `https://podcasts.example.com/s-abcdefgh/feed.xml` |
| Feed, images and audio | The delivery Worker serves public paths from R2 using Workers Cache. | Cloudflare serves requests to this hostname directly from the delivery bucket through its CDN. The delivery Worker still handles old links. |
| Cache management | PodAerie purges through the delivery Worker. No zone token is needed. | Configure Cache Rules for RSS, images and audio. The management Worker needs a zone ID and a Cache Purge token. |
| Automated feed readers | Cloudflare controls [Browser Integrity Check](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/). Some automated requests can be blocked before reaching the Worker. | Your zone’s rules apply. Test with podcast apps and feed readers after changing security settings. |
| Moving to another host | The Worker forwards the feed without a zone rule. | The CLI also manages a Single Redirect for the custom feed. Reserve a rule slot and grant [redirect permissions](deployment.md#optional-outgoing-feed-redirects). |

Both paths support downloads and seeking. Apps and caches can take time to reflect replacements or withdrawals. See the [playback and cache tests](verification.md#publication-and-listener-experience).

**The custom hostname exposes the delivery bucket.** Attaching it can make files for every Show in that bucket reachable at their object paths, even before you switch a particular Show’s feed. Keep private originals in the management bucket. Keep `r2.dev` disabled on both buckets.

## Switch one Show when you are ready

1. Follow [installation](installation.md) and [publish at least one Episode](getting-started.md) on `workers.dev`. PodAerie needs published audio to test the new address. (You can also pass `--custom-domain podcasts.example.com` during initial `podaerie setup` so the custom domain is ready right after your first Episode is published.)
2. Provision the custom delivery domain, Cache Rule, and `ZONE_PURGE_TOKEN` automatically with `podaerie setup` (see [required Cloudflare permissions](deployment.md#cloudflare-api-tokens)):

```sh
podaerie setup --update --workspace ~/podaerie-workspace --custom-domain podcasts.example.com --dry-run
podaerie setup --update --workspace ~/podaerie-workspace --custom-domain podcasts.example.com
```

   Each installation has one configured custom delivery hostname. Re-running the same `--custom-domain` is idempotent; changing or removing an already-configured custom domain is blocked while Shows may reference the previous origin. You choose which Shows advertise it. For manual setup without `podaerie setup`, see [deployment](deployment.md#optional-services).
3. Follow the [domain migration procedure](migration-and-restore.md#custom-domain-migration). Replace the hostname (and pass `<show-id>` if the workspace has multiple Shows). Check the destination before confirming.

```sh
podaerie delivery migrate --to https://podcasts.example.com
podaerie check --delivery
```

After the switch, the feed advertises the new URLs. Episode identifiers (GUIDs) stay the same. Old `workers.dev` feed, artwork and audio links return HTTP 301 to their new locations. **Keep the delivery Worker running.** Test the new feed in a podcast app and check an old link. If you roll back, keep the custom hostname available while clients still follow cached redirects.

**Leaving PodAerie?** Use [feed forwarding](migration-and-restore.md#move-to-another-podcast-host) instead. In both modes, `podaerie show redirect` forwards the feed to the new host, keeps existing media available and pauses edits until cancellation or retirement.
