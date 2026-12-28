import { McpServerName } from "@t3tools/contracts/agentTools";
import { ProjectId, SecretRef, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { ClientKind } from "@t3tools/contracts/background";
import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { ProviderInstanceMutation } from "@t3tools/contracts/providerInstance";
import { HostPressureLevel } from "@t3tools/contracts/resourceTelemetry";
import {
  BackgroundActivityProfile,
  BackgroundActivityProfileSelection,
  ClientSettingsSchema,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as ClientSettingsRegistry from "../../../clientSettings/ClientSettingsRegistry.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as McpSignIn from "../../../mcpApps/McpSignIn.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as Keybindings from "../../../keybindings.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const PreferenceFields = {
  environmentName: ServerSettings.fields.environmentName,
  defaultThreadEnvMode: ServerSettings.fields.defaultThreadEnvMode,
  newWorktreesStartFromOrigin: ServerSettings.fields.newWorktreesStartFromOrigin,
  enableProviderUpdateChecks: ServerSettings.fields.enableProviderUpdateChecks,
  backgroundActivity: Schema.Struct({ profile: BackgroundActivityProfileSelection }),
  sourceControlWritingStyle: Schema.Struct({
    mode: Schema.String,
    followChangeRequestTemplates: Schema.Boolean,
    customInstructions: Schema.String,
    truncated: Schema.Boolean,
  }),
};
const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerEnvironment.ServerEnvironment,
    Settings.ServerSettingsService,
    ThreadCommandExecutor.ThreadCommandExecutor,
    HostResources.HostResources,
    McpSignIn.McpSignIn,
  ],
};
const Machine = Schema.Struct({
  pressure: Schema.Struct({
    memory: HostPressureLevel,
    cpu: HostPressureLevel,
    io: HostPressureLevel,
    disk: HostPressureLevel,
  }).annotate({
    description:
      "Whether work here is stalling, by cause. `none` is fine even when busy; `elevated` slows agents; `severe` stalls or fails them.",
  }),
  cpuCount: Schema.Number,
  cpuUsedPercent: Schema.NullOr(Schema.Number),
  memoryAvailableGb: Schema.Number,
  memoryTotalGb: Schema.Number,
  diskFreeGb: Schema.NullOr(Schema.Number),
});
// Plain strings: the full command enum would cost every agent ~5 KB. Handlers decode them.
const KeybindingRuleFields = {
  key: Schema.String,
  command: Schema.String,
  when: Schema.optionalKey(Schema.String),
};
const fullAccessOnly = "Live full-access or default caller thread only.";
const EnvironmentReadTool = Tool.make("t3_environment_read", {
  ...shared,
  description:
    "Read this server's identity, preferences and current machine load. To pick the least loaded machine, read each linked environment and compare `machine`. Providers and models: `orchestrator_capabilities`.",
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
  success: Schema.Struct({
    environmentId: ExecutionEnvironmentDescriptor.fields.environmentId,
    label: Schema.String,
    serverVersion: Schema.String,
    platform: ExecutionEnvironmentDescriptor.fields.platform,
    preferences: Schema.Struct(PreferenceFields),
    /** Absent from older servers. */
    machine: Schema.optionalKey(Machine),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const EnvironmentPreferencesTool = Tool.make("t3_environment_preferences_update", {
  ...shared,
  description:
    "Update environment preferences. Live full-access or default caller only. Omitted fields stay; `''` clears.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    environmentName: ServerSettingsPatch.fields.environmentName,
    defaultThreadEnvMode: ServerSettingsPatch.fields.defaultThreadEnvMode,
    newWorktreesStartFromOrigin: ServerSettingsPatch.fields.newWorktreesStartFromOrigin,
    enableProviderUpdateChecks: ServerSettingsPatch.fields.enableProviderUpdateChecks,
    backgroundActivity: Schema.optionalKey(Schema.Struct({ profile: BackgroundActivityProfile })),
    sourceControlWritingStyle: ServerSettingsPatch.fields.sourceControlWritingStyle,
  }),
  success: Schema.Struct(PreferenceFields),
}).annotate(Tool.Destructive, true);
// A secret is never a plain value: settings.json holds plain values as written.
const McpValueRead = Schema.Union([Schema.String, Schema.Struct({ stored: Schema.Boolean })]);
const McpValueWrite = Schema.Union([
  Schema.String,
  Schema.Struct({ secretRef: SecretRef, prefix: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ stored: Schema.Literal(true) }),
]);
const mcpServerFields = <Value extends Schema.Top>(value: Value) =>
  Schema.Struct({
    enabled: Schema.optionalKey(Schema.Boolean),
    command: Schema.optionalKey(TrimmedNonEmptyString),
    args: Schema.optionalKey(Schema.Array(Schema.String)),
    eager: Schema.optionalKey(Schema.Boolean),
    env: Schema.optionalKey(Schema.Record(TrimmedNonEmptyString, value)),
    url: Schema.optionalKey(TrimmedNonEmptyString),
    headers: Schema.optionalKey(Schema.Record(TrimmedNonEmptyString, value)),
    oauth: Schema.optionalKey(
      Schema.Struct({
        clientId: TrimmedNonEmptyString,
        clientSecret: Schema.optionalKey(value),
      }),
    ),
  });
const mcpShared = {
  ...shared,
  dependencies: [...shared.dependencies, SecretRequests.SecretRequests, Project.ProjectService],
};
const McpServersReadTool = Tool.make("t3_mcp_servers_read", {
  ...mcpShared,
  description:
    "List the environment's MCP servers, or with `projectId` that project's own. A secret shows as `{ stored }`.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: Schema.optional(ProjectId),
  }),
  success: Schema.Struct({
    servers: Schema.Record(McpServerName, mcpServerFields(McpValueRead)),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const McpServerUpdateTool = Tool.make("t3_mcp_server_update", {
  ...mcpShared,
  description:
    "Add, replace or remove (`server: null`) an environment MCP server. Live full-access or default caller only. `command` (+ `args`, `env`) or `url` (+ `headers`, `oauth` for a client the user registered, as Google's need). `eager`: start `command` with every session, not on first use (watchers, ports). A secret is `${ENV_VAR}`, `{ secretRef, prefix? }` from `request_secret`, or `{ stored: true }` to keep one. With `projectId`, that project's; `{ enabled }` alone switches the environment's there.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: Schema.optional(ProjectId),
    name: McpServerName,
    server: Schema.NullOr(mcpServerFields(McpValueWrite)),
  }),
  success: Schema.Struct({
    servers: Schema.Record(McpServerName, mcpServerFields(McpValueRead)),
  }),
}).annotate(Tool.Destructive, true);
const SettingsReadTool = Tool.make("t3_settings_read", {
  ...shared,
  description: "Read every environment setting and the keybindings. Secrets come back masked.",
  dependencies: [...shared.dependencies, Keybindings.Keybindings],
  success: Schema.Struct({ settings: ServerSettings, keybindings: ResolvedKeybindingsConfig }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const SettingsUpdateTool = Tool.make("t3_settings_update", {
  ...shared,
  description: `Update environment settings. ${fullAccessOnly} \`patch\` takes the fields \`t3_settings_read\` returns; omitted fields are unchanged, but a field inside \`sourceControlHosts.<kind>\` is replaced whole, so resend its masked entries. A secret field takes \`secretRef:<ref>\` from \`request_secret\`, never a raw value; a masked value keeps the stored secret. Change providers one at a time with \`providerInstanceMutation\`.`,
  dependencies: [
    ...shared.dependencies,
    SecretRequests.SecretRequests,
    ChildProcessSpawner.ChildProcessSpawner,
    FileSystem.FileSystem,
    Path.Path,
  ],
  parameters: Schema.Struct({
    patch: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    providerInstanceMutation: Schema.optionalKey(ProviderInstanceMutation),
  }),
  success: ServerSettings,
}).annotate(Tool.Destructive, true);
const ClientSettingsReadTool = Tool.make("t3_client_settings_read", {
  ...shared,
  description:
    "Read the app settings of each web and desktop client connected now (theme, sidebar, chat width…). Each device keeps its own; mobile is not listed. `t3_settings_read` holds server settings.",
  dependencies: [...shared.dependencies, ClientSettingsRegistry.ClientSettingsRegistry],
  success: Schema.Struct({
    clients: Schema.Array(
      Schema.Struct({
        clientId: Schema.String,
        kind: ClientKind,
        label: Schema.optionalKey(Schema.String),
        os: Schema.optionalKey(Schema.String),
        browser: Schema.optionalKey(Schema.String),
        settings: ClientSettingsSchema,
      }),
    ),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const ClientSettingsUpdateTool = Tool.make("t3_client_settings_update", {
  ...shared,
  description: `Change app settings on one connected client; it applies at once. ${fullAccessOnly} \`clientId\` comes from \`t3_client_settings_read\`; \`patch\` takes its \`settings\` fields, omitted fields are unchanged. Returns what the client saved.`,
  dependencies: [...shared.dependencies, ClientSettingsRegistry.ClientSettingsRegistry],
  parameters: Schema.Struct({
    clientId: Schema.String,
    patch: Schema.Record(Schema.String, Schema.Unknown),
  }),
  success: ClientSettingsSchema,
}).annotate(Tool.Destructive, true);
const KeybindingUpsertTool = Tool.make("t3_keybinding_upsert", {
  ...shared,
  description: `Add or replace a keybinding. ${fullAccessOnly} Rule fields and command ids match the keybindings \`t3_settings_read\` returns; \`replace\` names the rule to swap out.`,
  dependencies: [...shared.dependencies, Keybindings.Keybindings],
  parameters: Schema.Struct({
    ...KeybindingRuleFields,
    replace: Schema.optionalKey(Schema.Struct(KeybindingRuleFields)),
  }),
  success: ResolvedKeybindingsConfig,
}).annotate(Tool.Destructive, true);
const KeybindingRemoveTool = Tool.make("t3_keybinding_remove", {
  ...shared,
  description: `Remove a keybinding. ${fullAccessOnly}`,
  dependencies: [...shared.dependencies, Keybindings.Keybindings],
  parameters: Schema.Struct(KeybindingRuleFields),
  success: ResolvedKeybindingsConfig,
}).annotate(Tool.Destructive, true);
export const EnvironmentToolkit = Toolkit.make(
  EnvironmentReadTool,
  EnvironmentPreferencesTool,
  McpServersReadTool,
  McpServerUpdateTool,
  SettingsReadTool,
  SettingsUpdateTool,
  ClientSettingsReadTool,
  ClientSettingsUpdateTool,
  KeybindingUpsertTool,
  KeybindingRemoveTool,
);
