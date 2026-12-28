// fork guard: fork/72-network-failure-resume
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as RelayClient from "@t3tools/shared/relayClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ServerSettings from "../serverSettings.ts";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import {
  makeNode,
  makeRun,
  makeThread,
  nodeUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  TEST_MODEL_SELECTION,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as CloudManagedEndpointRuntime from "../cloud/ManagedEndpointRuntime.ts";
import * as RelayClientLedger from "../cloud/RelayClientLedger.ts";
import * as ServerConfig from "../config.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import * as WorkflowForge from "../workflows/WorkflowForge.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const now = DateTime.makeUnsafe("2026-10-19T12:00:00.000Z");

const provider: ServerProvider = {
  instanceId: TEST_MODEL_SELECTION.instanceId,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: DateTime.formatIso(now),
  models: [
    { slug: TEST_MODEL_SELECTION.model, name: "Test model", isCustom: false, capabilities: null },
  ],
  slashCommands: [],
  skills: [],
};

const unused = () => Effect.die("The network resume guard does not call provider management");
const adapter = McpToolkitSupport.makeScriptedProviderAdapter({
  instanceId: provider.instanceId,
  driver: provider.driver,
  model: TEST_MODEL_SELECTION.model,
  cwd: process.cwd(),
  capabilities: CodexProviderCapabilities,
  turns: [],
});
const instance: ProviderInstance = {
  instanceId: provider.instanceId,
  driverKind: provider.driver,
  continuationIdentity: { driverKind: provider.driver, continuationKey: "codex:network-resume" },
  displayName: undefined,
  enabled: provider.enabled,
  snapshot: {
    getSnapshot: Effect.succeed(provider),
    refresh: Effect.succeed(provider),
    resolveMaintenance: unused,
    streamChanges: Stream.empty,
    applyUsageLimits: unused,
  },
  textGeneration: {
    generateBranchName: unused,
    generateCommitMessage: unused,
    generatePrContent: unused,
    generateReviewGuide: unused,
    generateThreadTitle: unused,
    generateTranscriptionPostProcessing: unused,
    findThreads: unused,
  },
  orchestrationAdapter: adapter,
};

const layerProviderInstance = Layer.effect(
  ProviderInstanceRegistry.ProviderInstanceRegistry,
  Effect.map(ProviderInstanceRegistry.ProviderInstanceRegistry, (registry) => ({
    ...registry,
    getInstance: (id: ProviderInstanceId) =>
      Effect.succeed(id === instance.instanceId ? instance : undefined),
    listInstances: Effect.succeed([instance]),
  })),
).pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty));

const layer = RuntimeLayer.layerProduction.pipe(
  Layer.provide(layerProviderInstance),
  Layer.provideMerge(RuntimeLayer.layerEventSink),
  Layer.provide(
    Layer.mergeAll(
      AnalyticsService.layer.pipe(
        Layer.provide(Layer.succeed(HostProcess.Environment, { DO_NOT_TRACK: "1" })),
      ),
      CloudManagedEndpointRuntime.layer.pipe(
        Layer.provide(RelayClientLedger.layerTest),
        Layer.provide(
          Layer.unwrap(
            Effect.map(ServerConfig.ServerConfig, ({ baseDir }) =>
              RelayClient.layerCloudflared({ baseDir }),
            ),
          ),
        ),
      ),
      Layer.effect(DeviceService.DeviceService, DeviceService.makeWithHosts(new Map())),
      DocumentText.layer,
      McpProviderSessions.layer,
      McpSessionRegistryTestkit.layer,
      ModelManifest.layerTest,
      PreviewManager.layer,
      VcsStatusBroadcaster.layer.pipe(
        Layer.provide(VcsStatusBroadcaster.layerAutoPullPolicy),
        Layer.provide(
          BackgroundPolicy.layer.pipe(
            Layer.provide(Layer.effect(HostPowerMonitor.HostPowerMonitor, HostPowerMonitor.make())),
          ),
        ),
      ),
      Layer.succeed(WorkflowForge.WorkflowForge, WorkflowForge.unavailable),
    ),
  ),
  Layer.provide(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 200 }))),
      ),
    ),
  ),
  Layer.provideMerge(
    McpToolkitSupport.makeMcpTestBaseLayer({
      name: "network-failure-resume-guard",
      providerRegistry: ProviderRegistryMock.layer([provider]),
      adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([adapter]),
      settings: { continueThreadsAfterServerUpdate: true },
    }),
  ),
);

it.effect("the production runtime resubmits a thread after a transport failure", () =>
  Effect.gen(function* () {
    const projects = yield* ProjectService.ProjectService;
    const sink = yield* EventSink.EventSinkV2;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projectId = ProjectId.make("network-resume-guard");
    const threadId = ThreadId.make("network-resume-guard");
    const runId = RunId.make("network-resume-failed-run");
    const rootNodeId = NodeId.make("network-resume-failed-node");
    yield* projects.create({
      commandId: CommandId.make("network-resume-project"),
      projectId,
      title: "Network resume guard",
      workspaceRoot: process.cwd(),
    });
    const failed = makeRun(threadId, runId, now, {
      rootNodeId,
      status: "failed",
      completedAt: now,
    });
    yield* sink.write({
      events: [
        threadCreatedEvent("resume-thread", makeThread(threadId, now, { projectId })),
        runEvent("resume-run", "run.created", { ...failed, status: "running", completedAt: null }),
        nodeUpdatedEvent(
          "resume-node",
          makeNode(threadId, rootNodeId, now, { runId, status: "failed" }),
        ),
        turnItemUpdatedEvent("resume-transport-error", {
          id: TurnItemId.make("resume-transport-error"),
          threadId,
          runId,
          nodeId: rootNodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "failed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "error",
          failure: {
            class: "transport_error",
            code: "claude_request_unanswered",
            message: "The provider connection closed.",
            retryable: false,
          },
        }),
        runEvent("resume-failed", "run.updated", failed),
      ],
    });
    const threads = yield* ThreadManagement.ThreadManagementService;
    const shell = yield* threads.getThreadShell(threadId);
    expect(shell).toMatchObject({
      latestRunId: runId,
      status: "failed",
      lastErrorClass: "transport_error",
      deletedAt: null,
      archivedAt: null,
      settledOverride: null,
      pendingRuntimeRequest: null,
      providerInstanceId: failed.providerInstanceId,
    });
    const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
    expect(settings.continueThreadsAfterServerUpdate).toBe(true);
    yield* TestClock.adjust("3 minutes");

    const { messages, runs } = yield* orchestrator.getThreadProjection(threadId);
    expect(messages).toContainEqual(
      expect.objectContaining({
        id: `message:network-resume:${runId}`,
        text: expect.stringContaining("Your last turn failed on a network error"),
      }),
    );
    const resumed = runs.find((run) => run.userMessageId === `message:network-resume:${runId}`);
    expect(resumed).toBeDefined();
    expect(resumed?.status).not.toBe("queued");
  }).pipe(Effect.provide(layer), (body) =>
    Effect.andThen(TestClock.setTime(now.epochMilliseconds), body),
  ),
);
