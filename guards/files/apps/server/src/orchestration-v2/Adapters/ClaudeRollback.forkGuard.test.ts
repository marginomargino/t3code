// fork guard: fork/58-claude-rollback-empty-turn
import { assert, it } from "@effect/vitest";
import { CheckpointId, ProviderTurnId } from "@t3tools/contracts/baseSchemas";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import { ClaudeSdkFrames, makeFakeClaudeQueryRunner } from "./ClaudeQueryFake.ts";

const defaultSettings = Schema.decodeSync(ClaudeSettings)({});

it.effect("rolls back past a silent provider continuation to the preceding Claude cursor", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-rollback-guard-" });
    const fake = yield* makeFakeClaudeQueryRunner({
      sessionId: "11111111-1111-4111-8111-111111111111",
      manual: true,
    });
    const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
      instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
      settings: defaultSettings,
      environment: { CLAUDE_CONFIG_DIR: home },
      attachmentsDir: home,
      fileSystem,
      path: yield* Path.Path,
      random: yield* SecureRandom.SecureRandom,
      idAllocator: yield* IdAllocator.IdAllocatorV2,
      queryRunner: fake.runner,
    });
    const harness = yield* AdapterHarness.open(adapter, { model: "claude-sonnet-4-6", cwd: home });
    const thread = yield* harness.ensureThread();
    const cursor = "00000000-0000-4000-8000-000000000648";
    const openingTurn = yield* thread.startTurn("Start the task.");
    const started = yield* openingTurn.awaitStarted();
    yield* fake.controller.emitAll([
      ClaudeSdkFrames.assistantText("Started.", { uuid: cursor }),
      ClaudeSdkFrames.result({ result: "Started." }),
    ]);
    yield* openingTurn.awaitTerminal();
    const preceding = {
      ...started,
      status: "completed" as const,
      nativeTurnRef: {
        driver: ClaudeAdapter.CLAUDE_PROVIDER,
        nativeId: cursor,
        strength: "weak" as const,
      },
    };
    const silent = {
      ...preceding,
      id: ProviderTurnId.make("silent-claude-turn"),
      ordinal: 2,
      nativeTurnRef: null,
    };
    const later = { ...preceding, id: ProviderTurnId.make("later-claude-turn"), ordinal: 3 };
    const rolledBack = yield* harness.session.rollbackThread({
      providerThread: thread.currentProviderThread(),
      target: {
        type: "provider_turn",
        checkpointId: CheckpointId.make("silent-claude-checkpoint"),
        appRunOrdinal: 2,
        providerTurn: silent,
        message: {
          role: "user",
          text: "Background work finished.",
          attachments: [],
          createdBy: "agent",
          creationSource: "provider",
        },
      },
      providerThreadTurns: [preceding, silent, later],
    });
    assert.strictEqual(rolledBack.providerThread.nativeConversationHeadRef?.nativeId, cursor);
  }).pipe(Effect.provide(AdapterHarness.testLayer())),
);
