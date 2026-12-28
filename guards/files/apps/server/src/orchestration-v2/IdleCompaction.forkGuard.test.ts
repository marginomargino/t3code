// fork guard: fork/57-idle-compaction-threshold
import { expect, it } from "@effect/vitest";
import {
  CheckpointId,
  CommandId,
  EventId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { IDLE_COMPACTION_TEXT } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import {
  makeMessage,
  makeProviderThread,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as EventSink from "./EventSink.ts";
import * as IdleCompactionService from "./IdleCompactionService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapterSupport.ts";

const now = DateTime.makeUnsafe("2026-10-19T12:00:00.000Z");

const layer = McpToolkitSupport.makeMcpTestBaseLayer({
  name: "idle-compaction-threshold-guard",
  settings: { idleCompaction: "beforeCacheExpires" },
  adapterRegistry: ProviderAdapterRegistry.layerSingle(
    McpToolkitSupport.makeScriptedProviderAdapter({
      instanceId: ProviderInstanceId.make("claudeAgent"),
      driver: ProviderDriverKind.make("claudeAgent"),
      model: "claude-sonnet-4-6",
      cwd: process.cwd(),
      capabilities: ClaudeProviderCapabilities,
      turns: [],
    }),
  ),
});

it.effect.each([
  { used: 849_999, expected: [] },
  { used: 850_000, expected: [IDLE_COMPACTION_TEXT] },
])(
  "only dispatches idle compaction at the context threshold ($used tokens)",
  ({ used, expected }) =>
    Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const sink = yield* EventSink.EventSinkV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectId = ProjectId.make("idle-compaction-threshold");
      const threadId = ThreadId.make("idle-compaction-thread");
      const runId = RunId.make("idle-compaction-run");
      const providerThreadId = ProviderThreadId.make("idle-compaction-provider-thread");
      const providerInstanceId = ProviderInstanceId.make("claudeAgent");
      const driver = ProviderDriverKind.make("claudeAgent");
      const modelSelection = { instanceId: providerInstanceId, model: "claude-sonnet-4-6" };
      yield* projects.create({
        commandId: CommandId.make("idle-compaction-project"),
        projectId,
        title: "Idle compaction guard",
        workspaceRoot: process.cwd(),
      });

      const thread = makeThread(threadId, now, {
        projectId,
        activeProviderThreadId: providerThreadId,
        providerInstanceId,
        modelSelection,
      });
      const run = makeRun(threadId, runId, now, {
        providerThreadId,
        providerInstanceId,
        modelSelection,
        checkpointId: CheckpointId.make("idle-compaction-checkpoint"),
      });
      yield* sink.write({
        events: [
          threadCreatedEvent("idle-thread", thread),
          messageUpdatedEvent(
            "idle-user-message",
            makeMessage(threadId, run.userMessageId, now, { role: "user", runId }),
          ),
          providerThreadUpdatedEvent(
            "idle-provider-thread",
            makeProviderThread(threadId, providerThreadId, now, { driver, providerInstanceId }),
          ),
          runEvent("idle-run", "run.created", { ...run, status: "running", completedAt: null }),
          {
            id: EventId.make("idle-provider-turn"),
            type: "provider-turn.updated",
            threadId,
            driver,
            providerInstanceId,
            occurredAt: now,
            payload: {
              id: ProviderTurnId.make("idle-provider-turn"),
              providerThreadId,
              nodeId: NodeId.make("idle-provider-node"),
              runAttemptId: null,
              nativeTurnRef: null,
              ordinal: 1,
              status: "completed",
              startedAt: now,
              completedAt: now,
              tokenUsage: {
                usedTokens: used,
                maxTokens: 1_000_000,
                promptCacheExpiresAt: DateTime.formatIso(DateTime.add(now, { minutes: 1 })),
                updatedAt: DateTime.formatIso(now),
              },
            },
          },
        ],
      });
      const evaluated = yield* Deferred.make<void>();
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          const end = span.end.bind(span);
          span.end = (...args) => {
            end(...args);
            if (span.name === "IdleCompactionService.compactWhenDue") {
              Deferred.doneUnsafe(evaluated, Effect.void);
            }
          };
          return span;
        },
      });
      yield* Effect.gen(function* () {
        yield* (yield* IdleCompactionService.make).start();
        yield* TestClock.adjust(0);
        yield* sink.write({ events: [runEvent("idle-completed", "run.updated", run)] });
        yield* Deferred.await(evaluated);
      }).pipe(Effect.withTracer(tracer));

      const { messages } = yield* orchestrator.getThreadProjection(threadId);
      expect(
        messages.map(({ text }) => text).filter((text) => text === IDLE_COMPACTION_TEXT),
      ).toEqual(expected);
    }).pipe(Effect.provide(layer), (body) =>
      Effect.andThen(TestClock.setTime(now.epochMilliseconds), body),
    ),
);
