# Deployment and permissions

For a first installation, use the [installation guide](installation.md) (`npm install -g cf @podaerie/cli` and `podaerie setup`). Use this reference to review architecture, Worker bindings, permissions, or optional features. [Compare delivery domains](delivery-domains.md) before configuring a custom hostname.

| Task | What you need |
| --- | --- |
| Publish on `workers.dev` | [Deployment access](#cloudflare-api-tokens), one PodAerie administrator secret and [two R2 key pairs](#credential-and-permission-inventory) (created automatically by `podaerie setup`). No zone permissions are required. |
| Edit titles or schedules | The management URL and PodAerie administrator secret. |
| Upload, inventory or clean up media | Also configure the CLI key pair for the management bucket. |
| Add a delivery domain | Run `podaerie setup [--update] --custom-domain <host>` with the [custom-domain permissions](#cloudflare-api-tokens) (or [configure both public Workers manually](#optional-services)) before [switching a Show](migration-and-restore.md#custom-domain-migration). |
| Forward a custom-domain feed to another host | [Configure zone access on your computer](#optional-outgoing-feed-redirects). |
| Export SQLite | Use the [separate Cloudflare CLI procedure](migration-and-restore.md#optional-offline-sqlite-copy). |

## Installation layout

`podaerie setup` deploys pre-bundled Worker artifacts shipped inside the `@podaerie/cli` npm package so the CLI and all three Workers always match the same release. See [tested configurations](verification.md).

An installation consists of two private R2 buckets (`<prefix>-m` and `<prefix>-d`) and three Workers (`<prefix>-m`, `<prefix>-d`, `<prefix>-c`). Keep `r2.dev` access disabled on both buckets. Bind both buckets to the management Worker; bind only the delivery bucket to the delivery Worker. The optional custom domain is attached to the delivery bucket, with a Cloudflare Cache Rule (`podaerie_cache_<prefix>`) for the public podcast paths and no caching of error responses. Configure an incomplete-multipart lifecycle on `<prefix>-m`; do not expire completed accepted objects. A custom domain makes its public podcast objects accessible through that domain, so the delivery bucket must contain only intended public material.

Because the two public Workers reference each other through service bindings, initial provisioning uses this ordered sequence:

1. Deploy a minimal, route-free placeholder Worker under the intended delivery name (`<prefix>-d`). Its only handler returns HTTP 404 and has no bindings or secrets.
2. Deploy the private copier (`<prefix>-c`) with its bucket names, account ID and R2 copy secrets. Do not give it a public route.
3. Deploy the configured management Worker (`<prefix>-m`), including its Durable Object SQLite migration (`ShowDO`), self-referencing `NOTIFIER`, delivery and copier bindings, and `ADMIN_TOKEN` secret. The management Worker must not expose an unauthenticated management API.
4. Replace the delivery placeholder with the configured delivery Worker (`<prefix>-d`) and its `ROUTING` service binding. Enable the intended `workers.dev` endpoints, then verify HTTP `401` unauthenticated and HTTP `200` authenticated checks.

Never put secrets in source files or commit temporary configuration files containing them.

## Redeploy or update Workers

Resolve pending operations in every workspace first. The server keeps only the latest operation receipt per Show. After updating the CLI (`npm install -g @podaerie/cli@latest`), run:

```sh
podaerie setup --update --workspace <dir> --dry-run
podaerie setup --update --workspace <dir>
```

`--update` preserves R2 buckets, runtime variables, and existing Worker secrets, redeploys `copier -> management -> delivery` in order, and verifies management reachability. Verify `podaerie show list` and `podaerie check --show <show-id> --delivery` on a published test Show.

An active Show Durable Object may continue running the previous deployment and its bindings after a new Worker version is deployed: Cloudflare's default [code update strategy](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/) is deferred, with a maximum delay of five minutes. Keep service interfaces compatible during that period.

## Optional services

Keep the two R2 key pairs separate when adding optional services.

- The CLI uses an R2 S3 API access key restricted to the management bucket, with the object operations required for reading, listing, uploading and explicit cleanup. Its `admin_token` matches the management Worker's `ADMIN_TOKEN` secret.
- The private copier Worker uses `PODAERIE_WORKER_R2_ACCESS_KEY_ID` and `PODAERIE_WORKER_R2_SECRET_ACCESS_KEY` for server-side promotion. Restrict the associated R2 credential to reading the management bucket and writing the delivery bucket as far as the available R2 permission model allows. The management Worker does not need these secrets.
- For custom-domain cache purge, the recommended path is `podaerie setup [--update] --custom-domain <host>` (which attaches the R2 Custom Domain with minimum TLS 1.2, manages a single PodAerie-owned Cache Rule `podaerie_cache_<prefix>`, creates a zone-scoped `Cache Purge` `ZONE_PURGE_TOKEN` on the management Worker only, and sets `CUSTOM_DELIVERY_BASE` / `CUSTOM_ZONE_ID`). When configuring manually, set `CUSTOM_DELIVERY_BASE` to the same HTTPS origin in both the management and delivery Workers, set `CUSTOM_ZONE_ID` in the management Worker, and store `ZONE_PURGE_TOKEN` as a Worker secret with the minimum applicable zone cache-purge permission. Do not give this token to the CLI.
- Email is optional: configure `EMAIL_FROM` and `EMAIL_TO`. For the free-plan path, enable Email Routing on the sender domain and verify the administrator's destination address; sending to verified routing destinations is free. Configure the `EMAIL` binding with `destination_address` set to that single destination. The sender must belong to the routing domain. Empty sender or destination leaves notifications unconfigured. Other recipient arrangements may require Email Sending and a paid plan. A send success indicates provider acceptance, not confirmed inbox delivery. See [routing destinations](https://developers.cloudflare.com/email-service/configuration/email-routing-addresses/) and [send binding restrictions](https://developers.cloudflare.com/email-service/configuration/send-bindings/).

## Cloudflare API tokens

Use interactive `cf auth login` or one administrator API token (`CLOUDFLARE_API_TOKEN`) on your computer, plus a separate purge-only token (`ZONE_PURGE_TOKEN`) in the management Worker for custom-domain delivery. A `workers.dev`-only installation needs no zone permissions or purge token. Ordinary Show and Episode edits use PodAerie authentication and do not need `cf` or a Cloudflare API token.

| Token and location | Scope | Cloudflare permission | When needed |
| --- | --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` on the administrator’s computer | PodAerie account | [Workers Scripts Write / Edit](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/update/) | Deploy and update the Workers, bindings and secrets. |
| Same administrator token | PodAerie account | [Workers R2 Storage Write / Edit](https://developers.cloudflare.com/api/resources/r2/subresources/buckets/methods/create/) | Provision and configure R2 buckets, lifecycle rules, and R2 Custom Domains, or run disposable live tests. |
| Same administrator token | PodAerie account | [Account API Tokens Edit](https://developers.cloudflare.com/fundamentals/api/how-to/create-via-api/) | Required for automatic least-privilege R2 S3 tokens and automatic `ZONE_PURGE_TOKEN` provisioning during `podaerie setup --custom-domain`. |
| Same administrator token | Delivery zone only | Zone: Read and DNS: Read (plus DNS: Edit if required for R2 Custom Domain attachment) | Required by `podaerie setup --custom-domain` to resolve the active zone and verify no conflicting DNS record exists before attaching a new custom domain. |
| Same administrator token | Delivery zone only | [Cache Settings Write / Edit](https://developers.cloudflare.com/cache/how-to/cache-rules/create-api/) | Required by `podaerie setup --custom-domain` to manage PodAerie's single Cache Rule (`podaerie_cache_<prefix>`) without touching unrelated rules. Omit only when configuring rules manually in the dashboard. |
| Same administrator token | Delivery zone only | [Dynamic URL Redirects Write](https://developers.cloudflare.com/rules/url-forwarding/single-redirects/create-api/) | Manage Single Redirects when moving a custom-domain feed to another host. |
| `ZONE_PURGE_TOKEN` in the management Worker only | Delivery zone only | [Cache Purge](https://developers.cloudflare.com/cache/guides/invalidate-cache/) only | Invalidate custom-domain caches when publishing, replacing or withdrawing content. |

[Create or edit API tokens](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/) with the account and zone policies above (or use interactive `cf auth login` as the easiest setup path). The [permissions reference](https://developers.cloudflare.com/fundamentals/api/reference/permissions/) also lists **Edit** for some write grants. Set `CLOUDFLARE_ACCOUNT_ID` (or pass `--account-id`) when using an API token with multiple accounts. Use the same zone ID for the CLI’s `PODAERIE_REDIRECT_ZONE_ID` and the management Worker’s `CUSTOM_ZONE_ID`. These IDs are identifiers, not credentials.

Keep `CLOUDFLARE_API_TOKEN` off all Workers. Only the management Worker receives the PodAerie `ADMIN_TOKEN`. The Worker can purge the entire selected zone, so restrict its token to that zone. For this setup the administrator token needs no Cache Purge permission. Configure DNS and Cache Rules before switching domains. On a dedicated delivery hostname, make the public paths eligible for caching, respect origin TTLs and disable caching for HTTP 300 and above. Verify an AAC range returns HTTP 206 and a cache HIT on repeat. Without a matching Cache Rule, AAC can return DYNAMIC and fail the migration check.

The PodAerie administrator secret and both R2 S3 key pairs are separate from these Cloudflare API tokens. See the inventory below.

## Credential and permission inventory

The following is the least-privilege configuration for the current implementation. Do not change an existing installation's credentials until replacements have been tested.

| Principal or credential | Required access | Scope and purpose |
| --- | --- | --- |
| CLI R2 S3 credential (`PODAERIE_CLI_R2_*`) | R2 **Object Read & Write** | Management bucket only: list, read, upload, multipart upload, same-bucket copy and delete staged or explicitly cleaned-up objects. It does not need access to the delivery bucket or bucket administration. |
| CLI management credential (`PODAERIE_ADMIN_TOKEN`) | Matching management Worker `ADMIN_TOKEN` | An application bearer secret, not a Cloudflare API token. It authorizes PodAerie management requests. |
| Copier R2 S3 credential (`PODAERIE_WORKER_R2_*`) | Management bucket **Object Read only**; delivery bucket **Object Read & Write** | The same S3 credential signs a server-side copy from management to delivery. Its intended policy grants only source read and destination write; R2's destination write permission also includes read and list. |
| Custom-domain purge credential (`ZONE_PURGE_TOKEN`) | Zone **Cache Purge** | Only the zone containing the custom delivery domain; installed as a management Worker secret. Not needed for workers.dev-only delivery. The permission is zone-wide, not limited by this application to its hostname. |
| Administrator credential (`CLOUDFLARE_API_TOKEN`) | [Account and optional zone permissions](#cloudflare-api-tokens) | Deployment, provisioning and optional custom-domain feed transfers from the administrator’s computer. |

R2's object-level permissions are for its S3-compatible API; they do not authorize the Cloudflare REST API used by `cf`. Object Read & Write includes deletion, so the CLI key can delete any object in its scoped management bucket outside PodAerie's application-level cleanup checks. Bucket creation, deletion and configuration are administrative operations and are not required by either runtime S3 credential. See [R2 authentication and permission groups](https://developers.cloudflare.com/r2/api/tokens/).

`podaerie setup` creates the two scoped Account Owned R2 API tokens automatically when the authenticated Cloudflare credential includes `Account API Tokens: Edit`. If you prefer manual dashboard creation (`--manual-r2-keys`), keep the CLI and Copier keys separate and avoid granting token-management permission to runtime credentials.

Management and delivery Workers use R2 bindings for their respective configured buckets, and Durable Object SQLite through its binding; they do not require R2 S3 keys for these accesses. The management Worker binds both buckets, while the delivery Worker binds only the delivery bucket. A binding is a capability available to its Worker, not a substitute for constraining who can deploy or modify that Worker. The mail binding and verified destination do not require an additional runtime API token.

For deployment, Cloudflare distinguishes creating a Worker from editing an existing one: its [Workers authorization documentation](https://developers.cloudflare.com/workers/authorization/workers/) describes product-level Admin for creation and scoped Editor for existing Workers. R2 bucket creation/configuration and optional DNS, domain and cache-rule setup are separate capabilities. Do not grant API-token creation, billing, KV or DNS modification merely for ordinary podcast operation.

### Verification before narrowing a live installation

Use separate disposable buckets, Workers, object keys and credentials; never test denied writes or deletions against existing content. Record permission names and results without secret values. Allow for R2 permission changes to propagate before interpreting a failure.

1. Create a CLI Object Read & Write key restricted to the disposable management bucket. Verify metadata pull/push, list, small and multipart audio uploads, same-bucket copy and cleanup of a synthetic staging object. Verify access to the delivery bucket and bucket administration is denied.
2. Create a copier key with separate source-read and destination-write policies. Verify a real application CopyObject and matching output bytes. Confirm writes/deletes to the source and access to an unrelated bucket are denied.
3. For a disposable custom-domain zone, test the application's prefix purge and a subsequent cache MISS using a separate zone-scoped Cache Purge-only token.
4. Independently test the deployment credential against already provisioned disposable resources; enumerate the exact operations and grants that succeed. Test initial provisioning separately.

Never commit credentials or generated secret files. The application uses R2's conditional destination CopyObject extension for multipart source staging; verify it in the disposable account before relying on it.

After configuration, verify direct uploads of representative 50 MiB and 100 MiB audio, immutable create-only behavior, server-side copy, future-release alarms, full and ranged delivery, caching and purge, withdrawals, optional email and per-Show migration/rollback. Measure actual Durable Object CPU and memory for representative archives. Local test elapsed time is not evidence of Cloudflare CPU usage or free-tier capacity.

## Optional outgoing feed redirects

For an outgoing transfer on a custom delivery domain, set `PODAERIE_REDIRECT_ZONE_ID` and use the administrator’s `CLOUDFLARE_API_TOKEN` with **Dynamic URL Redirects Write** for that zone. No third token is required. If you prefer a separate credential, set `PODAERIE_REDIRECT_API_TOKEN` with that zone permission instead of adding it to the administrator token. The override takes precedence. Unset it to use the administrator token. An empty or rejected override never triggers a fallback. A `workers.dev`-only transfer needs neither a zone ID nor a Cloudflare API token.

PodAerie checks the [Single Redirects](https://developers.cloudflare.com/rules/url-forwarding/single-redirects/create-api/) entrypoint before freezing the Show. Reserve one rule slot. The CLI uses the [Free plan limit](https://developers.cloudflare.com/rules/url-forwarding/) of ten rules. Check for earlier rules that could intercept the same hostname and feed path. A read-only token may pass the initial read and fail during rule creation. In that case correct the permissions and retry the same command. Do not remove unrelated rules.
