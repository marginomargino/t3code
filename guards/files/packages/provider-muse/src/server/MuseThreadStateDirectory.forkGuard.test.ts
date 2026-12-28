// fork guard: fork/69-thread-state-dir
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { MUSE_DEFAULT_MODEL } from "@t3tools/contracts/model";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";

import { MUSE_TEST_LAYER, makeFakeMuse, openMuseHarness } from "./fakeMuseHost.ts";

it.effect("passes the thread's state directory to the Muse host", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("muse-thread-state-guard");
    const instanceId = ProviderInstanceId.make("muse");
    const directory = "/thread-state/muse-guard";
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
    const fake = yield* makeFakeMuse();
    fake.host.initializeResult.grantedCapabilities.push("sessionMcp");
    let launchedDirectory: string | undefined;
    yield* openMuseHarness(fake, {
      threadId,
      modelSelection: { instanceId, model: MUSE_DEFAULT_MODEL },
      adapterOverrides: {
        createHost: async (options) => {
          launchedDirectory = options.environment?.T3CODE_THREAD_STATE_DIR;
          return fake.host;
        },
      },
    });
    assert.strictEqual(launchedDirectory, directory);
  }).pipe(Effect.provide(MUSE_TEST_LAYER)),
);
