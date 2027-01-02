import { randomBytes } from "node:crypto";
import { writeWorkspaceGuide } from "../agents";
import { writeWorkspaceGitignore } from "../gitignore";
import { credentialsDirectory, readSecrets } from "../config";
import { PODAERIE_VERSION } from "../version";
import { loadPrebuiltManifest, resolveWorkersDir } from "./build-output";
import {
  deriveResourceNames,
  formatDryRunPlan,
  parseArgs,
  promptConfirm,
  promptText,
  SetupUsageError,
  usageText,
  validatePrefix,
  type ResourceNames,
} from "./args";
import { checkCfPrerequisite, CloudflareClient, verifyManagementAuth, type WorkerRuntimeVars } from "./cloudflare";
import {
  preflightCustomDomain,
  provisionCustomDomain,
  toDryRunCustomDomainPlan,
  type CustomDomainPreflightPlan,
} from "./custom-domain";
import { provisionR2Credentials, redactSecrets } from "./r2-tokens";
import {
  buildManifest,
  credentialsFilePath,
  formatSetupSummary,
  initializeWorkspaceFiles,
  readInstallationManifest,
  readWorkspaceFallbackConfig,
  writeInstallationManifest,
  writeLocalCredentials,
} from "./workspace";

export interface SetupDependencies {
  client?: CloudflareClient;
  checkPrerequisite?: () => Promise<string>;
  env?: Readonly<Record<string, string | undefined>>;
  log?: (message: string) => void;
  errorLog?: (message: string) => void;
  promptText?: (label: string, defaultValue?: string) => Promise<string>;
  promptSecret?: (label: string) => Promise<string>;
  promptConfirm?: (label: string) => Promise<boolean>;
  fetchFn?: typeof fetch;
  generateAdminToken?: () => string;
  customDomainPollTimeoutMs?: number;
  customDomainPollIntervalMs?: number;
  authVerifyMaxAttempts?: number;
  authVerifyRetryDelayMs?: number;
  now?: () => Date;
}

async function resolveDeployedVersion(workersDir?: string): Promise<string> {
  return loadPrebuiltManifest(resolveWorkersDir(workersDir))
    .then((manifest) => manifest.version)
    .catch(() => PODAERIE_VERSION);
}

function inferPrefixFromBuckets(managementBucket?: string, deliveryBucket?: string): string | undefined {
  if (managementBucket?.endsWith("-m") && deliveryBucket?.endsWith("-d")) {
    const mPrefix = managementBucket.slice(0, -2);
    const dPrefix = deliveryBucket.slice(0, -2);
    if (mPrefix && mPrefix === dPrefix) return mPrefix;
  }
  return undefined;
}

export async function runSetup(argv: readonly string[], deps: SetupDependencies = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const log = deps.log ?? console.log;
  const errorLog = deps.errorLog ?? console.error;
  const askText = deps.promptText ?? ((label, def) => promptText(label, def));
  const askConfirm = deps.promptConfirm ?? ((label) => promptConfirm(label));
  const fetchFn = deps.fetchFn ?? fetch;
  const generateAdminToken = deps.generateAdminToken ?? (() => randomBytes(32).toString("hex"));

  const secretsToRedact: Array<string | undefined> = [
    env.CLOUDFLARE_API_TOKEN,
    env.PODAERIE_ADMIN_TOKEN,
    env.PODAERIE_CLI_R2_SECRET_ACCESS_KEY,
    env.PODAERIE_WORKER_R2_SECRET_ACCESS_KEY,
    env.ZONE_PURGE_TOKEN,
  ];

  try {
    const options = parseArgs(argv, env);
    if (options.help) {
      log(usageText());
      return 0;
    }

    const prerequisite = deps.checkPrerequisite ?? (!deps.client ? () => checkCfPrerequisite({ env: env as NodeJS.ProcessEnv }) : undefined);
    if (prerequisite) {
      await prerequisite();
    }

    const client = deps.client ?? new CloudflareClient({ env: env as NodeJS.ProcessEnv });
    const credDir = credentialsDirectory(env);
    const credPath = credentialsFilePath(env);

    if (options.mode === "update") {
      const existingManifest = await readInstallationManifest(options.workspace);
      const workspaceCfg = await readWorkspaceFallbackConfig(options.workspace);

      const requestedAccountId =
        options.accountId ?? existingManifest?.account_id ?? workspaceCfg?.accountId;
      const account = await client.resolveAccount(requestedAccountId);

      let names: ResourceNames;
      if (existingManifest && !options.prefix) {
        names = {
          prefix: existingManifest.prefix,
          managementWorker: existingManifest.workers.management,
          deliveryWorker: existingManifest.workers.delivery,
          copierWorker: existingManifest.workers.copier,
          managementBucket: existingManifest.buckets.management,
          deliveryBucket: existingManifest.buckets.delivery,
        };
      } else {
        const inferred =
          options.prefix ??
          inferPrefixFromBuckets(workspaceCfg?.managementBucket, workspaceCfg?.deliveryBucket) ??
          validatePrefix(await askText("Installation prefix"));
        names = deriveResourceNames(inferred);
      }

      const missing = await client.checkMissingForUpdate(names);
      if (missing.length > 0) {
        throw new Error(
          `Cannot update installation "${names.prefix}": missing Cloudflare resources:\n  - ${missing.join("\n  - ")}`,
        );
      }

      const [managementRuntime, deliveryRuntime] = await Promise.all([
        client.inspectWorkerRuntime(names.managementWorker),
        client.inspectWorkerRuntime(names.deliveryWorker),
      ]);
      let effectiveManagementRuntime: WorkerRuntimeVars = {
        ...managementRuntime,
        deliveryBase: managementRuntime.deliveryBase || existingManifest?.delivery_base || "",
      };
      let effectiveDeliveryRuntime: WorkerRuntimeVars = {
        ...deliveryRuntime,
      };

      let customDomainPlan: CustomDomainPreflightPlan | undefined;
      if (options.customDomain) {
        customDomainPlan = await preflightCustomDomain({
          mode: "update",
          client,
          accountId: account.accountId,
          names,
          customDomain: options.customDomain,
          zoneId: options.zoneId,
          managementRuntime: effectiveManagementRuntime,
          deliveryRuntime: effectiveDeliveryRuntime,
        });
      }

      if (options.dryRun) {
        log(
          formatDryRunPlan({
            mode: "update",
            accountId: account.accountId,
            accountName: account.accountName,
            names,
            workspace: options.workspace,
            credentialMode: "preserve",
            credentialsPath: credPath,
            customDomain: customDomainPlan ? toDryRunCustomDomainPlan(customDomainPlan) : undefined,
            preservedVars: {
              deliveryBase: effectiveManagementRuntime.deliveryBase,
              customDeliveryBase:
                effectiveManagementRuntime.customDeliveryBase || effectiveDeliveryRuntime.customDeliveryBase,
              customZoneId: effectiveManagementRuntime.customZoneId,
              emailFrom: effectiveManagementRuntime.emailFrom,
              emailTo: effectiveManagementRuntime.emailTo,
            },
          }),
        );
        return 0;
      }

      let zonePurgeToken: string | undefined;
      if (customDomainPlan) {
        const provisioned = await provisionCustomDomain({
          client,
          accountId: account.accountId,
          names,
          plan: customDomainPlan,
          log,
          pollTimeoutMs: deps.customDomainPollTimeoutMs,
          pollIntervalMs: deps.customDomainPollIntervalMs,
        });
        if (provisioned.zonePurgeToken) {
          zonePurgeToken = provisioned.zonePurgeToken;
          secretsToRedact.push(zonePurgeToken);
        }
        effectiveManagementRuntime = {
          ...effectiveManagementRuntime,
          customDeliveryBase: provisioned.origin,
          customZoneId: provisioned.zoneId,
          hasZonePurgeToken: effectiveManagementRuntime.hasZonePurgeToken || Boolean(zonePurgeToken),
        };
        effectiveDeliveryRuntime = {
          ...effectiveDeliveryRuntime,
          customDeliveryBase: provisioned.origin,
        };
      }

      const { managementUrl, deliveryBase } = await client.deployUpdate({
        accountId: account.accountId,
        names,
        managementRuntime: effectiveManagementRuntime,
        deliveryRuntime: effectiveDeliveryRuntime,
        zonePurgeToken,
        log,
      });

      const localSecrets = await readSecrets(credDir, env, workspaceCfg?.profile).catch(
        () => ({} as { admin_token?: string }),
      );
      secretsToRedact.push(localSecrets.admin_token);
      log("Verifying management endpoint reachability...");
      await verifyManagementAuth(managementUrl, localSecrets.admin_token, fetchFn, {
        maxAttempts: deps.authVerifyMaxAttempts,
        retryDelayMs: deps.authVerifyRetryDelayMs,
      });

      const finalCustomDeliveryBase =
        effectiveManagementRuntime.customDeliveryBase ||
        effectiveDeliveryRuntime.customDeliveryBase ||
        existingManifest?.custom_delivery_base ||
        undefined;
      const finalCustomZoneId =
        effectiveManagementRuntime.customZoneId ||
        existingManifest?.custom_zone_id ||
        undefined;

      const deployedVersion = await resolveDeployedVersion(client.workersDir);
      const deployedAt = (deps.now ?? (() => new Date()))().toISOString();

      const manifest = buildManifest({
        accountId: account.accountId,
        names,
        managementUrl,
        deliveryBase,
        customDeliveryBase: finalCustomDeliveryBase,
        customZoneId: finalCustomZoneId,
        deployedVersion,
        deployedAt,
      });
      await writeInstallationManifest(options.workspace, manifest);
      log(
        formatSetupSummary({
          mode: "update",
          manifest,
          workspace: options.workspace,
          credentialsPath: credPath,
        }),
      );
      return 0;
    }

    // Create mode
    const prefix = options.prefix ?? validatePrefix(await askText("Installation prefix (e.g. my-podcast)"));
    const names = deriveResourceNames(prefix);
    const account = await client.resolveAccount(options.accountId);

    const collisions = await client.checkCollisions(names);
    if (collisions.length > 0) {
      throw new Error(
        `Resource collision detected for prefix "${names.prefix}". Existing Cloudflare resources:\n  - ${collisions.join("\n  - ")}\nChoose a different --prefix or use --update to redeploy an existing installation.`,
      );
    }

    let customDomainPlan: CustomDomainPreflightPlan | undefined;
    if (options.customDomain) {
      customDomainPlan = await preflightCustomDomain({
        mode: "create",
        client,
        accountId: account.accountId,
        names,
        customDomain: options.customDomain,
        zoneId: options.zoneId,
      });
    }

    if (options.dryRun) {
      log(
        formatDryRunPlan({
          mode: "create",
          accountId: account.accountId,
          accountName: account.accountName,
          names,
          workspace: options.workspace,
          credentialMode: options.manualR2Keys ? "manual" : "auto",
          credentialsPath: credPath,
          customDomain: customDomainPlan ? toDryRunCustomDomainPlan(customDomainPlan) : undefined,
        }),
      );
      return 0;
    }

    // 1. Provision R2 buckets + safety defaults
    log(`Creating R2 buckets (${names.managementBucket}, ${names.deliveryBucket})...`);
    await client.createR2Bucket(names.managementBucket);
    await client.createR2Bucket(names.deliveryBucket);
    log("Verifying r2.dev public access is disabled on both buckets...");
    await client.verifyR2ManagedDomainDisabled(names.managementBucket);
    await client.verifyR2ManagedDomainDisabled(names.deliveryBucket);
    log(`Configuring 7-day incomplete-multipart lifecycle rule on ${names.managementBucket}...`);
    await client.configureIncompleteMultipartLifecycle(names.managementBucket, 7);

    // 2. Provision least-privilege R2 S3 credentials (auto with manual fallback)
    const r2Credentials = await provisionR2Credentials({
      accountId: account.accountId,
      names,
      manualR2Keys: options.manualR2Keys,
      provisioner: client,
      env,
      prompt: deps.promptSecret,
      log,
    });
    secretsToRedact.push(r2Credentials.cli.secretAccessKey, r2Credentials.copier.secretAccessKey);

    // 3. Provision optional custom domain (R2 domain, Cache Rule, zone-scoped ZONE_PURGE_TOKEN)
    let customDeliveryBase: string | undefined;
    let customZoneId: string | undefined;
    let zonePurgeToken: string | undefined;
    if (customDomainPlan) {
      const provisioned = await provisionCustomDomain({
        client,
        accountId: account.accountId,
        names,
        plan: customDomainPlan,
        log,
        pollTimeoutMs: deps.customDomainPollTimeoutMs,
        pollIntervalMs: deps.customDomainPollIntervalMs,
      });
      customDeliveryBase = provisioned.origin;
      customZoneId = provisioned.zoneId;
      if (provisioned.zonePurgeToken) {
        zonePurgeToken = provisioned.zonePurgeToken;
        secretsToRedact.push(zonePurgeToken);
      }
    }

    // 4. Generate ADMIN_TOKEN and deploy Workers in dependency order
    const adminToken = generateAdminToken();
    secretsToRedact.push(adminToken);

    const { managementUrl, deliveryBase } = await client.deployCreate({
      accountId: account.accountId,
      names,
      copierR2: r2Credentials.copier,
      adminToken,
      customDeliveryBase,
      customZoneId,
      zonePurgeToken,
      log,
    });

    // 5. Verify 401 unauthenticated / 200 authenticated
    log("Verifying management API authentication (401 unauthenticated, 200 authenticated)...");
    await verifyManagementAuth(managementUrl, adminToken, fetchFn, {
      maxAttempts: deps.authVerifyMaxAttempts,
      retryDelayMs: deps.authVerifyRetryDelayMs,
    });

    // 6. Initialize workspace files (keeping delivery_base on workers.dev), non-secret manifest, and local credentials
    await initializeWorkspaceFiles(options.workspace, {
      managementUrl,
      accountId: account.accountId,
      managementBucket: names.managementBucket,
      deliveryBucket: names.deliveryBucket,
      deliveryBase,
      profile: names.prefix,
    });
    const deployedVersion = await resolveDeployedVersion(client.workersDir);
    const deployedAt = (deps.now ?? (() => new Date()))().toISOString();

    const manifest = buildManifest({
      accountId: account.accountId,
      names,
      managementUrl,
      deliveryBase,
      customDeliveryBase,
      customZoneId,
      deployedVersion,
      deployedAt,
    });
    await writeInstallationManifest(options.workspace, manifest);

    await writeLocalCredentials({
      credDir,
      profile: names.prefix,
      secrets: {
        admin_token: adminToken,
        r2_access_key_id: r2Credentials.cli.accessKeyId,
        r2_secret_access_key: r2Credentials.cli.secretAccessKey,
      },
      force: options.force,
      confirmOverwrite: (path) =>
        askConfirm(`Existing credentials found for profile "${names.prefix}" in ${path}. Overwrite with the new installation credentials?`),
    });
    await writeWorkspaceGuide(options.workspace, errorLog);
    await writeWorkspaceGitignore(options.workspace, errorLog);

    log(
      formatSetupSummary({
        mode: "create",
        manifest,
        workspace: options.workspace,
        credentialsPath: credPath,
        credentialMode: r2Credentials.mode,
      }),
    );
    return 0;
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    errorLog(redactSecrets(rawMessage, secretsToRedact));
    return error instanceof SetupUsageError ? 2 : 1;
  }
}

