import { graphemePrefixByCodePoints } from "@t3tools/shared/graphemes";

import type {
  McpServerConfig,
  McpServerProjectOverride,
  McpServerVariable,
} from "@t3tools/contracts/agentTools";
import { type ProjectId, SecretRef } from "@t3tools/contracts/baseSchemas";
import { AgentClientSettingsPatch } from "@t3tools/contracts/clientSettingsBridge";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ProviderInstanceMutation } from "@t3tools/contracts/providerInstance";
import {
  ServerRemoveKeybindingInput,
  ServerUpsertKeybindingInput,
} from "@t3tools/contracts/server";
import { type ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import { mcpServerStartsEagerly } from "@t3tools/shared/agentTools";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ClientSettingsRegistry from "../../../clientSettings/ClientSettingsRegistry.ts";
import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as Keybindings from "../../../keybindings.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as McpSignIn from "../../../mcpApps/McpSignIn.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as Settings from "../../../serverSettings.ts";
import { mapSettingsUpdateSecrets } from "../../../settingsSecrets.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, unavailable } from "../../threadAccess.ts";
import { EnvironmentToolkit } from "./tools.ts";

function cutInstructions(text: string, limit: number) {
  const kept = graphemePrefixByCodePoints(text, limit);
  return { text: kept, truncated: kept.length < text.length };
}

export function preferences(settings: ServerSettings) {
  const {
    environmentName,
    defaultThreadEnvMode,
    newWorktreesStartFromOrigin,
    enableProviderUpdateChecks,
    backgroundActivity,
    sourceControlWritingStyle,
  } = settings;
  const instructions = cutInstructions(sourceControlWritingStyle.customInstructions, 4000);
  return {
    environmentName,
    defaultThreadEnvMode,
    newWorktreesStartFromOrigin,
    enableProviderUpdateChecks,
    backgroundActivity: { profile: backgroundActivity.profile },
    sourceControlWritingStyle: {
      ...sourceControlWritingStyle,
      customInstructions: instructions.text,
      truncated: instructions.truncated,
    },
  };
}
type McpServerEntry = McpServerConfig | McpServerProjectOverride;

/** MCP servers as `t3_mcp_servers_read` shows them: a secret only as `{ stored }`. */
function mcpServersView(settings: ServerSettings, projectId: ProjectId | undefined) {
  const servers: { readonly [name: string]: McpServerEntry } =
    projectId === undefined
      ? settings.mcpServers
      : (settings.projectSettingsOverrides[projectId]?.mcpServers ?? {});
  const values = (variables: ReadonlyArray<McpServerVariable>) =>
    Object.fromEntries(
      variables.map((variable) => [
        variable.name,
        variable.sensitive ? { stored: variable.value !== "" } : variable.value,
      ]),
    );
  return {
    servers: Object.fromEntries(
      Object.entries(servers).map(([name, { enabled, transport }]) => [
        name,
        transport === undefined
          ? { enabled }
          : transport.type === "stdio"
            ? {
                enabled,
                command: transport.command,
                args: transport.args,
                ...(mcpServerStartsEagerly(settings, projectId, name) ? { eager: true } : {}),
                env: values(transport.env),
              }
            : {
                enabled,
                url: transport.url,
                headers: values(transport.headers),
                ...(transport.oauth === undefined
                  ? {}
                  : {
                      oauth: {
                        clientId: transport.oauth.clientId,
                        ...(transport.oauth.clientSecret === undefined
                          ? {}
                          : {
                              clientSecret: transport.oauth.clientSecret.sensitive
                                ? { stored: transport.oauth.clientSecret.value !== "" }
                                : transport.oauth.clientSecret.value,
                            }),
                      },
                    }),
              },
      ]),
    ),
  };
}

type McpValue =
  | string
  | { readonly secretRef: SecretRef; readonly prefix?: string }
  | { readonly stored: true };
interface McpServerInput {
  readonly enabled?: boolean;
  readonly command?: string;
  readonly args?: ReadonlyArray<string>;
  readonly env?: { readonly [name: string]: McpValue };
  readonly eager?: boolean;
  readonly url?: string;
  readonly headers?: { readonly [name: string]: McpValue };
  readonly oauth?: { readonly clientId: string; readonly clientSecret?: McpValue };
}
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const mcpServerConfig = Effect.fn("EnvironmentToolkit.mcpServerConfig")(function* (
  server: McpServerInput,
  existing: McpServerEntry | undefined,
  projectId: ProjectId | undefined,
) {
  if ((server.command === undefined) === (server.url === undefined)) {
    return yield* invalid("Give either `command` or `url`.");
  }
  if (server.command !== undefined && server.headers !== undefined) {
    return yield* invalid("`headers` go with `url`.");
  }
  if (
    server.url !== undefined &&
    (server.args !== undefined || server.env !== undefined || server.eager !== undefined)
  ) {
    return yield* invalid("`args`, `env` and `eager` go with `command`.");
  }
  if (server.command !== undefined && server.oauth !== undefined) {
    return yield* invalid("`oauth` goes with `url`.");
  }
  const entries = Object.entries(
    (server.command === undefined ? server.headers : server.env) ?? {},
  );
  // Keys are stored per transport (env or header), so one survives only on the same transport.
  const transport = existing?.transport;
  const sameTransport =
    transport !== undefined && (server.command !== undefined) === (transport.type === "stdio");
  const stored = new Set(
    (!sameTransport ? [] : transport.type === "stdio" ? transport.env : transport.headers).flatMap(
      (variable) => (variable.sensitive && variable.value !== "" ? [variable.name] : []),
    ),
  );
  // Checked before any secretRef is used: each one is good for a single save.
  for (const [name, value] of entries) {
    if (typeof value === "string") continue;
    if ("stored" in value && !stored.has(name)) {
      return yield* invalid(`No secret is stored for ${name}.`);
    }
    if ("secretRef" in value && projectId === undefined) {
      return yield* invalid("A `secretRef` can only be used from the thread that asked for it.");
    }
  }
  const oauthSecret = server.oauth?.clientSecret;
  const storedOAuthSecret =
    transport?.type === "http" &&
    transport.oauth?.clientSecret?.sensitive === true &&
    transport.oauth.clientSecret.value !== "";
  if (oauthSecret !== undefined && typeof oauthSecret !== "string") {
    if ("stored" in oauthSecret && !storedOAuthSecret) {
      return yield* invalid("No OAuth client secret is stored for this server.");
    }
    if ("secretRef" in oauthSecret && projectId === undefined) {
      return yield* invalid("A `secretRef` can only be used from the thread that asked for it.");
    }
  }
  const secretRequests = yield* SecretRequests.SecretRequests;
  const variables = yield* Effect.forEach(
    entries,
    ([name, value]): Effect.Effect<McpServerVariable, OrchestratorMcpFailure> =>
      typeof value === "string"
        ? Effect.succeed({ name, value, sensitive: false })
        : "stored" in value
          ? Effect.succeed({ name, value: "", sensitive: true, valueRedacted: true })
          : secretRequests.consume({ ref: value.secretRef, projectId: projectId! }).pipe(
              Effect.mapError((error) => invalid(error.message)),
              Effect.map((secret) => ({
                name,
                value: (value.prefix ?? "") + secret,
                sensitive: true,
              })),
            ),
  );
  const clientSecret =
    oauthSecret === undefined
      ? undefined
      : typeof oauthSecret === "string"
        ? { value: oauthSecret, sensitive: false }
        : "stored" in oauthSecret
          ? { value: "", sensitive: true, valueRedacted: true }
          : yield* secretRequests
              .consume({ ref: oauthSecret.secretRef, projectId: projectId! })
              .pipe(
                Effect.mapError((error) => invalid(error.message)),
                Effect.map((secret) => ({
                  value: (oauthSecret.prefix ?? "") + secret,
                  sensitive: true,
                })),
              );
  const oauth =
    server.oauth === undefined
      ? {}
      : {
          oauth: {
            clientId: server.oauth.clientId,
            ...(clientSecret === undefined ? {} : { clientSecret }),
          },
        };
  return {
    enabled: server.enabled ?? true,
    transport:
      server.command === undefined
        ? { type: "http" as const, url: server.url!, headers: variables, ...oauth }
        : {
            type: "stdio" as const,
            command: server.command,
            args: server.args ?? [],
            env: variables,
          },
  } satisfies McpServerConfig;
});

/** A project's entry: its own server, or with only `enabled`, a switch on the environment's. */
const projectServerEntry = Effect.fn("EnvironmentToolkit.projectServerEntry")(function* (
  server: McpServerInput,
  existing: McpServerProjectOverride | undefined,
  inherited: McpServerConfig | undefined,
  projectId: ProjectId | undefined,
) {
  if (server.command !== undefined || server.url !== undefined) {
    const config = yield* mcpServerConfig(server, existing, projectId);
    return server.eager === undefined ? config : { ...config, eager: server.eager };
  }
  if (
    server.args !== undefined ||
    server.env !== undefined ||
    server.headers !== undefined ||
    server.eager !== undefined
  ) {
    return yield* invalid(
      "Give `command` or `url`, or only `enabled` to switch the environment's.",
    );
  }
  if (inherited === undefined) {
    return yield* invalid("The environment has no server by that name to switch.");
  }
  return { enabled: server.enabled ?? true } satisfies McpServerProjectOverride;
});

const requireProject = Effect.fn("EnvironmentToolkit.requireProject")(function* (
  projectId: ProjectId,
) {
  const projects = yield* Project.ProjectService;
  const project = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
  if (Option.isNone(project)) return yield* invalid("The project was not found.");
});

const GB = 1e9;
const gigabytes = (bytes: number) => Math.round((bytes / GB) * 10) / 10;

const machine = Effect.gen(function* () {
  const hostResources = yield* HostResources.HostResources;
  const [snapshot, pressure] = yield* Effect.all([hostResources.read, hostResources.readPressure], {
    concurrency: "unbounded",
  });
  return {
    pressure: {
      memory: pressure.memory,
      cpu: pressure.cpu,
      io: pressure.io,
      disk: pressure.disk,
    },
    cpuCount: snapshot.cpuCount,
    cpuUsedPercent:
      snapshot.cpuUtilization === null ? null : Math.round(snapshot.cpuUtilization * 100),
    memoryAvailableGb: gigabytes(snapshot.availableMemoryBytes),
    memoryTotalGb: gigabytes(snapshot.totalMemoryBytes),
    diskFreeGb:
      snapshot.diskFreeBytes === undefined || snapshot.diskFreeBytes === null
        ? null
        : gigabytes(snapshot.diskFreeBytes),
  };
});

const access = Effect.gen(function* () {
  const context = yield* readCaller();
  const environment = yield* Environment.ServerEnvironment;
  const descriptor = yield* environment.getDescriptor;
  if (descriptor.environmentId !== context.scope.environmentId)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential belongs to another environment.",
    });
  return { ...context, descriptor, settings: yield* Settings.ServerSettingsService };
});
const SECRET_REF_PREFIX = "secretRef:";
const decodeSecretRef = Schema.decodeUnknownOption(SecretRef);
// Tools advertise loose inputs (full schemas would cost every agent ~25 KB) and decode here.
const decodeOrInvalid = <S extends Schema.Top>(schema: S, input: unknown) =>
  Schema.decodeUnknownEffect(schema)(input, { onExcessProperty: "error" }).pipe(
    Effect.mapError(
      (error) => new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
    ),
  );
const rejected = (error: { readonly message: string }, note = "") =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message + note });
const mcpSettingsClient = { secretReferences: true, httpUsageLimitSources: true };

interface SettingsUpdate {
  readonly patch: ServerSettingsPatch;
  readonly providerInstanceMutation?: ProviderInstanceMutation | undefined;
}

/** Agents never write raw secrets: each one must be a one-use ref the user entered. */
const resolveSecretRefs = Effect.fn("EnvironmentHandlers.resolveSecretRefs")(function* (
  update: SettingsUpdate,
  projectId: ProjectId | undefined,
) {
  const refs = new Set<string>();
  let raw = false;
  mapSettingsUpdateSecrets(update, (secret) => {
    if (secret.sensitive && !secret.redacted && secret.value !== "") {
      if (secret.value.startsWith(SECRET_REF_PREFIX)) {
        refs.add(secret.value.slice(SECRET_REF_PREFIX.length));
      } else {
        raw = true;
      }
    }
    return secret;
  });
  if (raw)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Secret fields take `secretRef:<ref>` from `request_secret`, never a raw value.",
    });
  if (refs.size === 0) return { update, spentRefs: false };
  if (projectId === undefined)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Writing a secret needs a calling thread.",
    });
  // A consumed ref cannot be given back, so a later bad ref would burn an earlier one.
  if (refs.size > 1)
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Write one secret per update.",
    });
  const [ref] = refs;
  const decoded = decodeSecretRef(ref);
  if (ref === undefined || Option.isNone(decoded))
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "That secretRef is not valid.",
    });
  const secretRequests = yield* SecretRequests.SecretRequests;
  const value = yield* secretRequests
    .consume({ ref: decoded.value, projectId })
    .pipe(
      Effect.mapError(
        (error) => new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
      ),
    );
  const values = new Map([[ref, value]]);
  const resolved = mapSettingsUpdateSecrets(update, (secret) => {
    const value =
      secret.sensitive && secret.value.startsWith(SECRET_REF_PREFIX)
        ? values.get(secret.value.slice(SECRET_REF_PREFIX.length))
        : undefined;
    return value === undefined ? secret : { value, redacted: false };
  });
  return { update: resolved, spentRefs: true };
});

const withCallerLock = Effect.fn("EnvironmentHandlers.withCallerLock")(function* <A, E, R>(
  update: Effect.Effect<A, E, R>,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  return yield* scope.thread === undefined
    ? update
    : executor.withLock(scope.thread.threadId, update);
});

export const layer = McpToolAccess.toLayer(EnvironmentToolkit, {
  t3_environment_read: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const { descriptor, settings } = yield* access;
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      return {
        environmentId: descriptor.environmentId,
        label: descriptor.label,
        serverVersion: descriptor.serverVersion,
        platform: descriptor.platform,
        preferences: preferences(current),
        machine: yield* machine,
      };
    }),
  ),
  t3_environment_preferences_update: McpToolAccess.writesEnvironment((patch, check) =>
    withCallerLock(
      Effect.gen(function* () {
        // The turn may have ended, or the thread's modes changed, while this waited for the lock.
        yield* check;
        const { settings } = yield* access;
        return preferences(
          yield* settings.updateSettings(patch).pipe(Effect.mapError(unavailable)),
        );
      }),
    ),
  ),
  t3_settings_read: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const { settings } = yield* access;
      const keybindings = yield* Keybindings.Keybindings;
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      const snapshot = yield* keybindings.getSnapshot.pipe(Effect.mapError(unavailable));
      return {
        settings: Settings.redactServerSettingsForClient(current, mcpSettingsClient),
        keybindings: snapshot.keybindings,
      };
    }),
  ),
  t3_mcp_servers_read: McpToolAccess.reads(({ projectId }) =>
    Effect.gen(function* () {
      const { settings } = yield* access;
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      if (projectId !== undefined) yield* requireProject(projectId);
      return mcpServersView(current, projectId);
    }),
  ),
  t3_mcp_server_update: McpToolAccess.writesEnvironment(({ projectId, name, server }, check) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const update = Effect.gen(function* () {
        const { caller } = yield* check;
        const { settings } = yield* access;
        const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
        if (
          server?.eager !== undefined &&
          isManagedSettingPath(settings.managedPolicy, "eagerMcpServers")
        )
          return yield* invalid("A policy sets which servers start with every session.");
        if (projectId !== undefined) {
          yield* requireProject(projectId);
          const entry =
            server === null
              ? null
              : yield* projectServerEntry(
                  server,
                  current.projectSettingsOverrides[projectId]?.mcpServers?.[name],
                  current.mcpServers[name],
                  caller?.projectId,
                );
          const saved = yield* settings
            .updateProjectMcpServer(projectId, name, entry)
            .pipe(Effect.mapError(unavailable));
          return mcpServersView(saved, projectId);
        }
        const config =
          server === null
            ? null
            : yield* mcpServerConfig(server, current.mcpServers[name], caller?.projectId);
        const saved = yield* (yield* McpSignIn.McpSignIn)
          .saveServer({ threadId: scope.thread?.threadId, name, config, eager: server?.eager })
          .pipe(
            Effect.mapError((error) =>
              error._tag === "ProviderMcpSignInError"
                ? new OrchestratorMcpFailure({ code: "orchestration_error", message: error.detail })
                : unavailable(),
            ),
          );
        return mcpServersView(saved, undefined);
      });
      return yield* scope.thread === undefined
        ? update
        : executor.withLock(scope.thread.threadId, update);
    }),
  ),
  t3_settings_update: McpToolAccess.writesEnvironment(
    ({ patch: rawPatch = {}, providerInstanceMutation }, check) =>
      withCallerLock(
        Effect.gen(function* () {
          // The turn may have ended, or the thread's modes changed, while this waited for the lock.
          const { caller } = yield* check;
          const patch = yield* decodeOrInvalid(ServerSettingsPatch, rawPatch);
          if (patch.rememberCodexMcpToolApproval !== undefined)
            return yield* invalid("Respond to the pending tool approval to save an approval.");
          if (
            patch.defaultSidebarRowLayout !== undefined ||
            patch.defaultSidebarRowLayoutSetAt !== undefined
          )
            return yield* invalid(
              "Use `t3_theme_set` to change the environment's sidebar row layout.",
            );
          if (
            patch.mcpServers !== undefined ||
            Object.values(patch.projectSettingsOverrides ?? {}).some(
              (overrides) => overrides?.mcpServers !== undefined,
            )
          )
            return yield* invalid("Use `t3_mcp_server_update` to change MCP servers.");
          if (patch.providerInstances !== undefined)
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message:
                "`patch.providerInstances` replaces every provider; use `providerInstanceMutation`.",
            });
          const { settings } = yield* access;
          const { update, spentRefs } = yield* resolveSecretRefs(
            { patch, providerInstanceMutation },
            caller?.projectId,
          );
          return yield* Settings.applyClientSettingsUpdate(
            settings,
            update,
            mcpSettingsClient,
          ).pipe(
            Effect.mapError((error) =>
              rejected(
                error,
                spentRefs
                  ? " The secretRef was spent; ask the user again with request_secret."
                  : "",
              ),
            ),
          );
        }),
      ),
  ),
  t3_client_settings_read: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      yield* access;
      const registry = yield* ClientSettingsRegistry.ClientSettingsRegistry;
      return { clients: yield* registry.list };
    }),
  ),
  t3_client_settings_update: McpToolAccess.writesEnvironment(
    ({ clientId, patch: rawPatch }, check) =>
      withCallerLock(
        Effect.gen(function* () {
          // The turn may have ended, or the thread's modes changed, while this waited for the lock.
          yield* check;
          yield* access;
          const patch = yield* decodeOrInvalid(AgentClientSettingsPatch, rawPatch);
          const registry = yield* ClientSettingsRegistry.ClientSettingsRegistry;
          return yield* registry
            .update(clientId, patch)
            .pipe(Effect.mapError((error) => rejected(error)));
        }),
      ),
  ),
  t3_keybinding_upsert: McpToolAccess.writesEnvironment((rule, check) =>
    withCallerLock(
      Effect.gen(function* () {
        yield* check;
        const input = yield* decodeOrInvalid(ServerUpsertKeybindingInput, rule);
        const keybindings = yield* Keybindings.Keybindings;
        return yield* keybindings.upsertKeybindingRule(input).pipe(
          Effect.map((state) => state.keybindings),
          Effect.mapError((error) => rejected(error)),
        );
      }),
    ),
  ),
  t3_keybinding_remove: McpToolAccess.writesEnvironment((rule, check) =>
    withCallerLock(
      Effect.gen(function* () {
        yield* check;
        const input = yield* decodeOrInvalid(ServerRemoveKeybindingInput, rule);
        const keybindings = yield* Keybindings.Keybindings;
        return yield* keybindings.removeKeybindingRule(input).pipe(
          Effect.map((state) => state.keybindings),
          Effect.mapError((error) => rejected(error)),
        );
      }),
    ),
  ),
});
