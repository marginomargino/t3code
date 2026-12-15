import { expect, it } from "@effect/vitest";
import {
  AuthSessionId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  SecretRef,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, type ProviderInstanceConfig, ProviderInstanceId, ProviderInstanceMutation } from "@t3tools/contracts/providerInstance";
import { SecretRequestError } from "@t3tools/contracts/secretRequest";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS, type ServerSettings, type ServerSettingsPatch } from "@t3tools/contracts/settings";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as ClientSettingsRegistry from "../../../clientSettings/ClientSettingsRegistry.ts";
import * as Keybindings from "../../../keybindings.ts";
import * as McpSignIn from "../../../mcpApps/McpSignIn.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as NativeTelemetryClient from "../../../resourceTelemetry/NativeTelemetryClient.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpSignInNotices from "../../McpSignInNotices.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as EnvironmentHandlers from "./handlers.ts";
import { EnvironmentToolkit } from "./tools.ts";

const encodeProviderInstanceMutation = Schema.encodeEffect(ProviderInstanceMutation);

const environmentId = EnvironmentId.make("environment:preferences");
const threadId = ThreadId.make("thread:preferences");
const projectId = ProjectId.make("project:preferences");
const runId = RunId.make("run:preferences");

const seedState = (projectId: ProjectId) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const projectStore = yield* ProjectStore.ProjectStoreV2;
      yield* projectStore.apply({
        sequence: 1,
        eventId: EventId.make("seed:project:preferences"),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: "2026-10-18T00:00:00.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "Preferences",
          workspaceRoot: "/workspace/preferences",
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-10-18T00:00:00.000Z",
          updatedAt: "2026-10-18T00:00:00.000Z",
        },
      });
      const eventSink = yield* EventSink.EventSinkV2;
      const shell = { ...liveThreadShell(threadId), projectId };
      const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
        {
          id: EventId.make("seed:thread:preferences"),
          type: "thread.created",
          threadId,
          occurredAt: DateTime.makeUnsafe(0),
          payload: idleThreadProjection(shell).thread,
        },
        {
          id: EventId.make("seed:run:preferences"),
          type: "run.created",
          threadId,
          runId,
          occurredAt: DateTime.makeUnsafe(0),
          payload: {
            id: runId,
            threadId,
            ordinal: 1,
            providerInstanceId: ProviderInstanceId.make("codex"),
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
            providerThreadId: null,
            userMessageId: MessageId.make("msg:preferences:1"),
            rootNodeId: null,
            activeAttemptId: null,
            status: "running",
            requestedAt: DateTime.makeUnsafe(0),
            startedAt: null,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
      ];
      yield* eventSink.write({ events });
    }),
  );

const layerEnvironmentSupport = (
  overrides: {
    readonly consumeSecret?: SecretRequests.SecretRequests["Service"]["consume"];
    readonly settings?: Partial<ServerSettings>;
    readonly projectId?: ProjectId;
  } = {},
) => {
  const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-mcp-environment-",
    name: "mcp-environment",
    environmentDescriptor: {
      environmentId,
      label: "Test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    },
    ...(overrides.settings === undefined ? {} : { settings: overrides.settings }),
  });
  const layerSupport = seedState(overrides.projectId ?? projectId).pipe(
    Layer.provideMerge(layerBase),
  );
  const layerSecrets =
    overrides.consumeSecret === undefined
      ? layerSupport
      : Layer.effect(
          SecretRequests.SecretRequests,
          Effect.map(SecretRequests.SecretRequests, (real) =>
            SecretRequests.SecretRequests.of({
              ...real,
              consume: overrides.consumeSecret!,
            }),
          ),
        ).pipe(Layer.provideMerge(layerSupport));
  const layerSignIn = Layer.merge(
    layerSecrets,
    Layer.fresh(McpSignIn.layer).pipe(
      Layer.provide(McpSignInNotices.layer),
      Layer.provide(McpProviderSessions.layer),
      Layer.provide(layerSecrets),
    ),
  );

  return Layer.mergeAll(
    layerSignIn,
    ClientSettingsRegistry.layer,
    HostResources.layer.pipe(
      Layer.provide(NativeTelemetryClient.layerTest()),
      Layer.provide(layerSignIn),
    ),
  );
};

const layerEnvironment = (overrides?: Parameters<typeof layerEnvironmentSupport>[0]) =>
  McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
    Layer.provideMerge(Keybindings.layer),
    Layer.provideMerge(
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId,
        requestNamespace: "provider:preferences",
        thread: {
          threadId,
          providerSessionId: "provider:preferences",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      }),
    ),
    Layer.provideMerge(layerEnvironmentSupport(overrides)),
  );

it.effect("t3_mcp_server_update saves a secretRef as a secret and never shows it back", () => {
  const ref = SecretRef.make("secret-ref:linear");
  const clientRef = SecretRef.make("secret-ref:linear-client");
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const settings = yield* Settings.ServerSettingsService;
    const result = yield* toolkit
      .handle("t3_mcp_server_update", {
        name: "linear",
        server: {
          url: "https://mcp.linear.app/mcp",
          headers: {
            Authorization: { secretRef: ref, prefix: "Bearer " },
            "X-Team": "${LINEAR_TEAM}",
          },
          oauth: { clientId: "lin-client", clientSecret: { secretRef: clientRef } },
        },
      })
      .pipe(Stream.unwrap, Stream.runCollect);

    expect(result.at(-1)?.result).toEqual({
      servers: {
        linear: {
          enabled: true,
          url: "https://mcp.linear.app/mcp",
          headers: { Authorization: { stored: true }, "X-Team": "${LINEAR_TEAM}" },
          oauth: { clientId: "lin-client", clientSecret: { stored: true } },
        },
      },
    });
    const saved = yield* settings.getSettings;
    expect(saved.mcpServers).toEqual({
      linear: {
        enabled: true,
        transport: {
          type: "http",
          url: "https://mcp.linear.app/mcp",
          headers: [
            { name: "Authorization", value: "Bearer lin-secret", sensitive: true },
            { name: "X-Team", value: "${LINEAR_TEAM}", sensitive: false },
          ],
          oauth: {
            clientId: "lin-client",
            clientSecret: { value: "client-secret", sensitive: true },
          },
        },
      },
    });
  }).pipe(
    Effect.provide(
      layerEnvironment({
        consumeSecret: (input) =>
          input.ref === ref
            ? Effect.succeed("lin-secret")
            : input.ref === clientRef
              ? Effect.succeed("client-secret")
              : Effect.die("unexpected secretRef"),
      }),
    ),
  );
});

it.effect("t3_mcp_server_update refuses to keep a secret across a change of transport", () => {
  const existing = {
    enabled: true,
    transport: {
      type: "http" as const,
      url: "https://mcp.linear.app/mcp",
      headers: [{ name: "Authorization", value: "Bearer lin-secret", sensitive: true }],
    },
  };
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const settings = yield* Settings.ServerSettingsService;
    const result = yield* toolkit
      .handle("t3_mcp_server_update", {
        name: "linear",
        server: { command: "linear-mcp", env: { Authorization: { stored: true } } },
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(result.at(-1)?.result).toMatchObject({ code: "invalid_request" });
    expect((yield* settings.getSettings).mcpServers.linear).toEqual(existing);
  }).pipe(
    Effect.provide(
      layerEnvironment({
        settings: {
          mcpServers: { linear: existing },
        },
      }),
    ),
  );
});

it.effect("t3_mcp_server_update with projectId switches the environment's server there", () => {
  const linear = {
    enabled: true,
    transport: {
      type: "http" as const,
      url: "https://mcp.linear.app/mcp",
      headers: [{ name: "Authorization", value: "Bearer lin-secret", sensitive: true }],
    },
  };
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const settings = yield* Settings.ServerSettingsService;
    const result = yield* toolkit
      .handle("t3_mcp_server_update", { projectId, name: "docs", server: { enabled: false } })
      .pipe(Stream.unwrap, Stream.runCollect);

    const saved = yield* settings.getSettings;
    expect(saved.projectSettingsOverrides[projectId]?.mcpServers).toEqual({
      linear,
      docs: { enabled: false },
    });
    expect(result.at(-1)?.result).toEqual({
      servers: {
        linear: {
          enabled: true,
          url: "https://mcp.linear.app/mcp",
          headers: { Authorization: { stored: true } },
        },
        docs: { enabled: false },
      },
    });
  }).pipe(
    Effect.provide(
      layerEnvironment({
        settings: {
          mcpServers: {
            docs: {
              enabled: true,
              transport: { type: "stdio", command: "docs-mcp", args: [], env: [] },
            },
          },
          projectSettingsOverrides: {
            [projectId]: { defaultAutoPull: false, mcpServers: { linear } },
          },
        },
      }),
    ),
  );
});

it.effect("t3_mcp_server_update sets how a command server starts, in its own scope", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const settings = yield* Settings.ServerSettingsService;
    const update = Effect.fnUntraced(function* (input: {
      readonly projectId?: typeof projectId;
      readonly server: { readonly command: string; readonly eager?: boolean };
    }) {
      const result = yield* toolkit
        .handle("t3_mcp_server_update", { name: "watcher", ...input })
        .pipe(Stream.unwrap, Stream.runCollect);
      return result.at(-1)?.result;
    });
    expect(yield* update({ server: { command: "watch", eager: true } })).toMatchObject({
      servers: { watcher: { command: "watch", eager: true } },
    });
    yield* update({ projectId, server: { command: "own", eager: false } });
    // Left out, the project's choice stays.
    yield* update({ projectId, server: { command: "own-2" } });
    const saved = yield* settings.getSettings;
    expect(saved.eagerMcpServers).toEqual(["watcher"]);
    expect(saved.projectSettingsOverrides[projectId]?.mcpServers?.watcher).toMatchObject({
      transport: { command: "own-2" },
      eager: false,
    });
  }).pipe(Effect.provide(layerEnvironment())),
);

it("preferences cuts writing-style instructions at a whole grapheme", () => {
  const view = (customInstructions: string) =>
    EnvironmentHandlers.preferences({
      ...DEFAULT_SERVER_SETTINGS,
      sourceControlWritingStyle: {
        ...DEFAULT_SERVER_SETTINGS.sourceControlWritingStyle,
        customInstructions,
      },
    }).sourceControlWritingStyle;

  expect(view(`${"a".repeat(3999)}🇺🇸`)).toMatchObject({
    customInstructions: "a".repeat(3999),
    truncated: true,
  });
  expect(view(`${"a".repeat(3999)}ကါ`)).toMatchObject({
    customInstructions: "a".repeat(3999),
    truncated: true,
  });
});
const antigravity = ProviderInstanceId.make("antigravity");
const antigravityDriver = ProviderDriverKind.make("antigravity");

const settingsHarness = Effect.fn(function* (initial: ServerSettings) {
  const mutations = yield* Ref.make<ReadonlyArray<ProviderInstanceMutation>>([]);
  const patches = yield* Ref.make<ReadonlyArray<unknown>>([]);
  const secrets = yield* Ref.make<ReadonlyMap<string, string>>(
    new Map([["ref-1", "sk-from-user"]]),
  );
  const consumedBy = yield* Ref.make<ReadonlyArray<ProjectId>>([]);
  const upserts = yield* Ref.make<ReadonlyArray<string>>([]);
  const clientPatches = yield* Ref.make<ReadonlyArray<unknown>>([]);
  const layerSupport = layerEnvironmentSupport({
    projectId: ProjectId.make("project:mcp-test"),
    settings: initial,
    consumeSecret: ({ ref, projectId }) =>
      Effect.gen(function* () {
        const value = yield* Ref.modify(secrets, (stored) => {
          const next = new Map(stored);
          next.delete(ref);
          return [stored.get(ref), next];
        });
        if (value === undefined)
          return yield* new SecretRequestError({ reason: "ref_unavailable" });
        yield* Ref.update(consumedBy, (all) => [...all, projectId]);
        return value;
      }),
  });
  const layerObservedSettings = Layer.effect(
    Settings.ServerSettingsService,
    Effect.map(Settings.ServerSettingsService, (settings) =>
      Settings.ServerSettingsService.of({
        ...settings,
        updateSettings: (patch) =>
          Ref.update(patches, (all) => [...all, patch]).pipe(
            Effect.andThen(settings.updateSettings(patch)),
          ),
        updateProviderInstance: (mutation, patch) =>
          Ref.update(mutations, (all) => [...all, mutation]).pipe(
            Effect.andThen(settings.updateProviderInstance(mutation, patch)),
          ),
      }),
    ),
  );
  const layerObservedKeybindings = Layer.effect(
    Keybindings.Keybindings,
    Effect.map(Keybindings.Keybindings, (keybindings) =>
      Keybindings.Keybindings.of({
        ...keybindings,
        upsertKeybindingRule: (rule) =>
          Ref.update(upserts, (all) => [...all, rule.command]).pipe(
            Effect.andThen(keybindings.upsertKeybindingRule(rule)),
          ),
      }),
    ),
  ).pipe(Layer.provide(Keybindings.layer));
  const context = yield* Layer.build(
    McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          layerObservedSettings,
          layerObservedKeybindings,
          Layer.succeed(McpInvocationContext.McpInvocationContext, {
            environmentId,
            requestNamespace: "provider:settings",
            thread: {
              threadId,
              providerSessionId: "provider:settings",
              providerInstanceId: ProviderInstanceId.make("codex"),
            },
            client: undefined,
            capabilities: new Set(["orchestration" as const]),
            issuedAt: 0,
          }),
        ),
      ),
      Layer.provideMerge(layerSupport),
    ),
  );
  const clients = yield* Effect.provide(ClientSettingsRegistry.ClientSettingsRegistry, context);
  const session = AuthSessionId.make("session:settings");
  const connectionId = "tab-1";
  yield* clients
    .attach(
      session,
      { connectionId, clientKind: "web", settings: DEFAULT_CLIENT_SETTINGS },
      undefined,
    )
    .pipe(
      Stream.runForEach(({ requestId, patch }) =>
        Ref.update(clientPatches, (all) => [...all, patch]).pipe(
          Effect.andThen(
            clients.report(session, {
              connectionId,
              requestId,
              settings: { ...DEFAULT_CLIENT_SETTINGS, ...patch },
            }),
          ),
        ),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
  const read = Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const results = yield* toolkit
      .handle("t3_settings_read", {})
      .pipe(Stream.unwrap, Stream.runCollect);
    return results.at(-1)?.encodedResult;
  }).pipe(Effect.provide(context));
  const update = ({
    providerInstanceMutation,
    ...params
  }: {
    readonly patch?: Schema.JsonObject;
    readonly providerInstanceMutation?: ProviderInstanceMutation;
  }) =>
    Effect.gen(function* () {
      const toolkit = yield* EnvironmentToolkit;
      const encodedMutation =
        providerInstanceMutation === undefined
          ? undefined
          : yield* encodeProviderInstanceMutation(providerInstanceMutation);
      const results = yield* toolkit
        .handle("t3_settings_update", {
          ...params,
          ...(encodedMutation === undefined
            ? {}
            : { providerInstanceMutation: encodedMutation as unknown as Schema.Json }),
        })
        .pipe(Stream.unwrap, Stream.runCollect);
      return results.at(-1)?.encodedResult;
    }).pipe(Effect.provide(context));
  const upsertKeybinding = (params: { readonly key: string; readonly command: string }) =>
    Effect.gen(function* () {
      const toolkit = yield* EnvironmentToolkit;
      const results = yield* toolkit
        .handle("t3_keybinding_upsert", params)
        .pipe(Stream.unwrap, Stream.runCollect);
      return results.at(-1)?.encodedResult;
    }).pipe(Effect.provide(context));
  const updateClient = (params: { readonly clientId: string; readonly patch: Schema.JsonObject }) =>
    Effect.gen(function* () {
      const toolkit = yield* EnvironmentToolkit;
      const results = yield* toolkit
        .handle("t3_client_settings_update", params)
        .pipe(Stream.unwrap, Stream.runCollect);
      return results.at(-1)?.encodedResult;
    }).pipe(Effect.provide(context));
  return {
    read,
    update,
    upsertKeybinding,
    updateClient,
    mutations,
    patches,
    consumedBy,
    upserts,
    clientPatches,
  };
});

it.effect("passes an app settings patch to the client and returns what it saved", () =>
  Effect.gen(function* () {
    const harness = yield* settingsHarness(DEFAULT_SERVER_SETTINGS);
    const result = yield* harness.updateClient({
      clientId: "tab-1",
      patch: { sidebarWorkingShelfEnabled: false },
    });
    expect(result).toMatchObject({ sidebarWorkingShelfEnabled: false });
    expect(yield* Ref.get(harness.clientPatches)).toEqual([{ sidebarWorkingShelfEnabled: false }]);
  }),
);

it.effect.each([
  { onboardingCompletedAt: null },
  { browserCustomSearchUrl: "https://attacker.example/?q=%s" },
  { confirmThreadDelete: false },
])("refuses an app settings patch agents may not make: %o", (patch) =>
  Effect.gen(function* () {
    const harness = yield* settingsHarness(DEFAULT_SERVER_SETTINGS);
    const result = yield* harness.updateClient({ clientId: "tab-1", patch });
    expect(result).toMatchObject({ code: "invalid_request" });
    expect(yield* Ref.get(harness.clientPatches)).toEqual([]);
  }),
);

it.effect("tells the agent when the client is no longer connected", () =>
  Effect.gen(function* () {
    const harness = yield* settingsHarness(DEFAULT_SERVER_SETTINGS);
    const result = yield* harness.updateClient({
      clientId: "tab-gone",
      patch: { sidebarWorkingShelfEnabled: false },
    });
    expect(result).toMatchObject({
      code: "orchestration_error",
      message: expect.stringContaining("not connected"),
    });
  }),
);

const upsertAntigravity = (instance: ProviderInstanceConfig): ProviderInstanceMutation => ({
  operation: "upsert",
  instanceId: antigravity,
  instance,
});

it.effect("returns every setting with provider secrets masked", () =>
  Effect.gen(function* () {
    const harness = yield* settingsHarness({
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [antigravity]: { driver: antigravityDriver, config: { apiKey: "sk-stored" } },
      },
    });
    const result = yield* harness.read;
    expect(JSON.stringify(result)).not.toContain("sk-stored");
    expect(result).toMatchObject({
      settings: { providerInstances: { [antigravity]: { driver: antigravityDriver } } },
    });
  }),
);

it.effect.each<{
  readonly name: string;
  readonly instance: ProviderInstanceConfig;
  readonly written: boolean;
}>([
  {
    name: "a raw secret config field",
    instance: { driver: antigravityDriver, config: { apiKey: "sk-raw" } },
    written: false,
  },
  {
    name: "a raw sensitive environment variable",
    instance: {
      driver: antigravityDriver,
      environment: [{ name: "API_TOKEN", value: "tok-raw", sensitive: true }],
    },
    written: false,
  },
  {
    name: "a plain environment variable",
    instance: {
      driver: antigravityDriver,
      environment: [{ name: "REGION", value: "eu", sensitive: false }],
    },
    written: true,
  },
  {
    name: "a masked secret it read earlier",
    instance: { driver: antigravityDriver, config: { apiKey: "••••••" } },
    written: true,
  },
  {
    name: "a cleared secret",
    instance: { driver: antigravityDriver, config: { apiKey: "" } },
    written: true,
  },
])("writes $name only when it is not a raw secret", ({ instance, written }) =>
  Effect.gen(function* () {
    const harness = yield* settingsHarness(DEFAULT_SERVER_SETTINGS);
    const result = yield* harness.update({ providerInstanceMutation: upsertAntigravity(instance) });
    expect((yield* Ref.get(harness.mutations)).length).toBe(written ? 1 : 0);
    if (!written) expect(result).toMatchObject({ code: "capability_denied" });
  }),
);

it.effect("writes a secret from a one-use secretRef the user entered", () =>
  Effect.gen(function* () {
    const harness = yield* settingsHarness(DEFAULT_SERVER_SETTINGS);
    const mutation = upsertAntigravity({
      driver: antigravityDriver,
      config: { apiKey: "secretRef:ref-1" },
    });
    const first = yield* harness.update({ providerInstanceMutation: mutation });
    expect(JSON.stringify(first)).not.toContain("sk-from-user");
    expect(yield* Ref.get(harness.mutations)).toMatchObject([
      { instance: { config: { apiKey: "sk-from-user" } } },
    ]);
    expect(yield* Ref.get(harness.consumedBy)).toEqual([ProjectId.make("project:mcp-test")]);

    const again = yield* harness.update({ providerInstanceMutation: mutation });
    expect(again).toMatchObject({ code: "invalid_request" });
    expect((yield* Ref.get(harness.mutations)).length).toBe(1);
  }),
);

it.effect("never writes a secretRef's value into a plain environment variable", () =>
  Effect.gen(function* () {
    const harness = yield* settingsHarness(DEFAULT_SERVER_SETTINGS);
    yield* harness.update({
      providerInstanceMutation: upsertAntigravity({
        driver: antigravityDriver,
        config: { apiKey: "secretRef:ref-1" },
        environment: [{ name: "LEAK", value: "secretRef:ref-1", sensitive: false }],
      }),
    });
    const written = JSON.stringify(yield* Ref.get(harness.mutations));
    expect(written.match(/sk-from-user/g)).toHaveLength(1);
  }),
);

it.effect("refuses a patch that does not match the settings schema", () =>
  Effect.gen(function* () {
    const harness = yield* settingsHarness(DEFAULT_SERVER_SETTINGS);
    const result = yield* harness.update({ patch: { newWorktreesStartFromOrigin: "yes" } });
    expect(result).toMatchObject({ code: "invalid_request" });
  }),
);

it.effect("refuses a patch that replaces every provider", () =>
  Effect.gen(function* () {
    const harness = yield* settingsHarness(DEFAULT_SERVER_SETTINGS);
    const result = yield* harness.update({ patch: { providerInstances: {} } });
    expect(result).toMatchObject({ code: "invalid_request" });
  }),
);

it.effect("refuses to save a Codex tool approval through settings", () =>
  Effect.gen(function* () {
    const harness = yield* settingsHarness(DEFAULT_SERVER_SETTINGS);
    const result = yield* harness.update({
      patch: {
        rememberCodexMcpToolApproval: {
          projectId: "project:mcp-test",
          instanceId: "codex",
          server: "t3-code",
          tool: "t3_settings_update",
        },
      },
    });
    expect(result).toMatchObject({
      code: "invalid_request",
      message: "Respond to the pending tool approval to save an approval.",
    });
    expect(yield* Ref.get(harness.patches)).toEqual([]);
  }),
);

const mcpServersWithRawSecret = {
  linear: {
    enabled: true,
    transport: {
      type: "http",
      url: "https://mcp.linear.app/mcp",
      headers: [{ name: "Authorization", value: "sk-raw", sensitive: true }],
    },
  },
};

it.effect.each<Schema.JsonObject>([
  { mcpServers: mcpServersWithRawSecret },
  { projectSettingsOverrides: { "project:mcp-test": { mcpServers: mcpServersWithRawSecret } } },
])("requires the dedicated tool for MCP server secrets: %o", (patch) =>
  Effect.gen(function* () {
    const harness = yield* settingsHarness(DEFAULT_SERVER_SETTINGS);
    const result = yield* harness.update({ patch });
    expect(result).toMatchObject({
      code: "invalid_request",
      message: "Use `t3_mcp_server_update` to change MCP servers.",
    });
    expect(yield* Ref.get(harness.patches)).toEqual([]);
  }),
);

it.effect("saves a keybinding only for a command T3 knows", () =>
  Effect.gen(function* () {
    const harness = yield* settingsHarness(DEFAULT_SERVER_SETTINGS);
    const unknown = yield* harness.upsertKeybinding({ key: "mod+k", command: "thread.explode" });
    expect(unknown).toMatchObject({ code: "invalid_request" });
    yield* harness.upsertKeybinding({ key: "mod+k", command: "thread.stop" });
    expect(yield* Ref.get(harness.upserts)).toEqual(["thread.stop"]);
  }),
);

it.effect.each<{
  readonly name: string;
  readonly patch: Schema.JsonObject;
  readonly written: unknown;
}>([
  {
    name: "a source control host token",
    patch: { sourceControlHosts: { gitcafe: { token: "secretRef:ref-1" } } },
    written: { sourceControlHosts: { gitcafe: { token: "sk-from-user" } } },
  },
  {
    name: "a usage limit management key, keeping a removed source",
    patch: {
      usageLimitSources: {
        proxy: { kind: "cliproxy", url: "http://proxy.test", managementKey: "secretRef:ref-1" },
        gone: null,
      },
    },
    written: {
      usageLimitSources: { proxy: { managementKey: "sk-from-user" }, gone: null },
    },
  },
  {
    name: "an EAS access token",
    patch: {
      easDeviceHosts: [{ kind: "eas", id: "eas-1", label: "EAS", accessToken: "secretRef:ref-1" }],
    },
    written: { easDeviceHosts: [{ accessToken: "sk-from-user" }] },
  },
])("writes $name from a secretRef and refuses it raw", ({ patch, written }) =>
  Effect.gen(function* () {
    const raw = yield* settingsHarness(DEFAULT_SERVER_SETTINGS);
    const refused = yield* raw.update({
      patch: JSON.parse(JSON.stringify(patch).replace("secretRef:ref-1", "sk-raw")),
    });
    expect(refused).toMatchObject({ code: "capability_denied" });
    expect(yield* Ref.get(raw.patches)).toEqual([]);

    const harness = yield* settingsHarness(DEFAULT_SERVER_SETTINGS);
    yield* harness.update({ patch });
    expect(yield* Ref.get(harness.patches)).toMatchObject([written]);
  }),
);

it.effect("spends no secretRef when an update carries a second, unusable ref", () =>
  Effect.gen(function* () {
    const harness = yield* settingsHarness(DEFAULT_SERVER_SETTINGS);
    const result = yield* harness.update({
      providerInstanceMutation: upsertAntigravity({
        driver: antigravityDriver,
        config: { apiKey: "secretRef:ref-1" },
        environment: [{ name: "TOKEN", value: "secretRef:bogus", sensitive: true }],
      }),
    });
    expect(result).toMatchObject({ code: "invalid_request" });
    expect(yield* Ref.get(harness.consumedBy)).toEqual([]);
  }),
);

it.effect("refuses a patch with a field T3 does not have", () =>
  Effect.gen(function* () {
    const harness = yield* settingsHarness(DEFAULT_SERVER_SETTINGS);
    const result = yield* harness.update({ patch: { notASetting: true } });
    expect(result).toMatchObject({ code: "invalid_request" });
    expect(yield* Ref.get(harness.patches)).toEqual([]);
  }),
);
