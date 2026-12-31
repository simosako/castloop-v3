# Environment diagnostics EGM design review

Reviewed `openspec/changes/environment-diagnostics/` (`proposal.md`, `design.md`, `specs/cli-workspace-and-profiles/spec.md`, `tasks.md`) against existing CLI credential, API, R2, and status implementations (`packages/cli/src/config.ts`, `api.ts`, `r2.ts`, `status.ts`, `operations.ts`, `main.ts`) on 2027-01-01 before implementation.

## Scope

Credential handling, profile isolation, endpoint selection, bounded remote probing, and output redaction for `podaerie doctor` and shared troubleshooting guidance in `status` and `check`.

## Findings and decisions

### D1 — Secret redaction across both streams (P0 gate)

- **Risk**: `parseToml`, `parseCredentialsToml`, Node `fetch`, and AWS S3 SDK exceptions (`S3ServiceException`) can embed raw configuration lines, secret tokens, Access Key IDs, request headers, object keys, or raw HTTP/XML response bodies in `error.message` or `error.stack`.
- **Decision**: Never propagate raw exception strings, raw TOML/JSON content, HTTP response bodies, `Location` headers, object keys, or secret values/prefixes/lengths into diagnostic stdout, stderr, or JSON output. Construct all diagnostic text and JSON fields (`code`, `target`, `message`, `likely_cause`, `next_action`) exclusively from fixed allowlisted templates and safe allowlisted values (numeric HTTP status codes, integer protocol versions, validated config keys, and validated profile names matching `profileNamePattern`). Verify with sentinel secret strings across both stdout and stderr in unit and CLI integration tests.

### D2 — Strict profile isolation and environment precedence (P0 gate)

- **Risk**: Named profile resolution could accidentally fall back to legacy top-level keys in `credentials.toml`, or silently ignore an empty `PODAERIE_*` environment override, diverging from `config.ts` (`readSecrets` / `resolveProfile`). Malformed `PODAERIE_PROFILE` or `credentials.toml` could throw uncaught exceptions or leak file contents.
- **Decision**: Reuse `resolveProfile` and `readSecrets` precedence rules directly:
  - Profile selection: `PODAERIE_PROFILE` (when non-empty) > `.podaerie/config.toml` `profile` > legacy top-level. Never borrow missing keys from legacy top-level or another named profile when a named profile is active.
  - Credential values: `PODAERIE_ADMIN_TOKEN`, `PODAERIE_CLI_R2_ACCESS_KEY_ID`, and `PODAERIE_CLI_R2_SECRET_ACCESS_KEY` take precedence over `credentials.toml`, even when set to the empty string `""` (which masks the file value and reports the credential as missing/empty).
  - Validate that present secret strings do not contain control characters (`\r`, `\n`, `\0`) before sending them in HTTP headers or S3 signing; report an invalid-format finding without printing the value.
  - Treat missing/malformed `.podaerie/config.toml`, invalid `PODAERIE_PROFILE`, or unreadable/malformed `credentials.toml` as structured diagnostic findings (exit 1) rather than uncaught errors. Report credential presence and safe source category only (`env`, `profile`, `legacy`, `missing`), never values.

### D3 — Endpoint origin validation and redirect rejection (P0 gate)

- **Risk**: Following HTTP 3xx redirects on `GET /v1/capabilities` would transmit `Authorization: Bearer <admin_token>` to an untrusted target. Using `redirect: "error"` alone can make redirects indistinguishable from generic transport errors across runtimes.
- **Decision**: Validate `management_url` and `r2_endpoint` with the same origin policy as `config.ts` / `api.ts` / `r2.ts` (HTTPS origin, or local HTTP `localhost` / `127.0.0.1` / `[::1]`; no userinfo, path beyond `/`, query, or fragment) before issuing any network request. Execute the capabilities probe with `redirect: "manual"`, immediately cancel any response body on 3xx responses, never inspect or echo `Location`, and classify 3xx explicitly as `management_redirect`. Also catch runtime redirect errors if a transport enforces `redirect: "error"`. Keep existing `managementRequest` and `requireGuards` behavior unchanged for all other callers.

### D4 — HTTP status preservation before payload parsing (P1 gate)

- **Risk**: `managementRequest` maps 404 and malformed 200 responses on `/v1/capabilities` to `unsupported_worker`, which would misclassify a wrong URL or misconfigured proxy as a known incompatible Worker version and could conflate auth rejection with protocol mismatch.
- **Decision**: Add a dedicated bounded probe (`probeManagementCapabilities`) in `api.ts` that inspects HTTP status before parsing JSON:
  - `401` → authentication rejected (do not infer protocol compatibility).
  - `403` → forbidden / blocked (do not infer protocol compatibility).
  - `300..399` → redirect rejected.
  - `404` → capabilities endpoint missing (advise checking `management_url`, newly deployed `workers.dev` propagation, and Worker version without claiming a specific installed version).
  - `500..599` → management service error.
  - `200` → bounded UTF-8 JSON read (64 KiB cap): strict `capabilitiesV4Schema` passes; a valid JSON object with a different integer `protocol_version` reports confirmed protocol mismatch; malformed JSON or unexpected shape reports malformed capabilities without claiming a specific installed version.

### D5 — Bounded R2 read-only probe and timeout limits (P1 gate)

- **Risk**: `createR2Client` defaults to `maxAttempts: 3` with no request timeout; an unreachable endpoint could hang diagnostics. Returning or logging any listed key could leak private Show/Episode paths. Claiming general R2 readiness from `ListObjectsV2` would mislead administrators about upload permission.
- **Decision**: Probe management and R2 independently using per-service `AbortSignal.timeout` deadlines (default 10s, injectable in tests) and bounded attempts (`maxAttempts: 2` on the diagnostic S3 client, honoring the shared abort signal), destroying the client in `finally`. Send a single `ListObjectsV2Command({ Bucket, MaxKeys: 1 })`, discard all returned keys and continuation tokens, and never call `GetObject`, `HeadObject`, `PutObject`, or `DeleteObject`. Classify `NoSuchBucket`/404, auth failure (401 / `InvalidAccessKeyId` / `SignatureDoesNotMatch` / `ExpiredToken`), permission denied (403 / `AccessDenied`), timeout, connectivity, 5xx, and generic fallback without exposing raw SDK error text. State explicitly in output and docs that listing does not verify upload or write permission.

### D6 — Read-only invariants and CLI guard alignment (P1 gate)

- **Risk**: Running `doctor` outside a workspace or during interrupted local ID recovery could accidentally create files, trigger retries, invoke `cf`, or be blocked by the `preAction` guard.
- **Decision**: Allow `doctor` through `main.ts`'s `preAction` interrupted-ID guard alongside `status`. Never write workspace files, never invoke `cf`, and note in output that `cf` is only required for `podaerie setup` (deployment and Worker updates). Keep `doctor` exit codes strict: `0` when all required checks pass, `1` when any required check fails or cannot run due to missing prerequisites, and `2` for invalid CLI invocations before any remote check.

## Outcome

No unresolved P0 or P1 design blockers remain. Approved to proceed to Task 1.2.
