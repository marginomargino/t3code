// fork guard: fork/69-thread-state-dir
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import { makeFakeClaudeQueryRunner } from "./ClaudeQueryFake.ts";

const defaultSettings = Schema.decodeSync(ClaudeSettings)({});

it.effect("passes the thread's state directory to the Claude query process", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-state-guard-" });
    const path = yield* Path.Path;
    const directory = path.join(home, "thread-state");
    const threadId = ThreadId.make("thread-state-guard");
    const instanceId = ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID;
    yield* (yield* McpProviderSessions.McpProviderSessions).set({
      environmentId: EnvironmentId.make("env-state-guard"),
      threadId,
      providerSessionId: "mcp-state-guard",
      providerInstanceId: instanceId,
      endpoint: "http://127.0.0.1:43123/mcp",
      authorizationHeader: "Bearer unused-test-token",
      browserToolsAvailable: false,
      threadStateDirectory: directory,
    });
    const fake = yield* makeFakeClaudeQueryRunner({
      sessionId: "11111111-1111-4111-8111-111111111111",
      manual: true,
    });
    const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
      instanceId,
      settings: defaultSettings,
      environment: { CLAUDE_CONFIG_DIR: home },
      attachmentsDir: home,
      fileSystem,
      path,
      random: yield* SecureRandom.SecureRandom,
      idAllocator: yield* IdAllocator.IdAllocatorV2,
      queryRunner: fake.runner,
    });
    const harness = yield* AdapterHarness.open(adapter, {
      threadId,
      model: "claude-sonnet-4-6",
      cwd: home,
    });
    const thread = yield* harness.ensureThread();
    yield* thread.startTurn("Open a session.");
    assert.strictEqual(fake.controller.latestOptions()?.env?.T3CODE_THREAD_STATE_DIR, directory);
  }).pipe(Effect.provide(AdapterHarness.testLayer())),
);
