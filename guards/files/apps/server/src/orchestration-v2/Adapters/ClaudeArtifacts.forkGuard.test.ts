// fork guard: fork/90-claude-artifacts
import { assert, it } from "@effect/vitest";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import * as ProviderInstallationGate from "../../provider/ProviderInstallationGate.ts";
import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import { makeFakeClaudeQueryRunner } from "./ClaudeQueryFake.ts";

const defaultSettings = Schema.decodeSync(ClaudeSettings)({});

it.effect("enables Artifact tools in the SDK query for a default Claude instance", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-claude-artifacts-" });
    const fake = yield* makeFakeClaudeQueryRunner({
      sessionId: "11111111-1111-4111-8111-111111111111",
      manual: true,
    });
    const adapter = yield* ClaudeAdapter.createClaudeAdapter(
      {
        instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
        displayName: undefined,
        enabled: true,
        config: defaultSettings,
        environment: [{ name: "CLAUDE_CONFIG_DIR", value: home, sensitive: false }],
      },
      {},
    ).pipe(
      Effect.provideService(ClaudeAdapter.ClaudeAgentSdkQueryRunner, fake.runner),
      Effect.provideService(HostProcess.Environment, { HOME: home, PATH: "/usr/bin:/bin" }),
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provide(
        Layer.merge(
          ServerConfig.layerTest(home, { prefix: "t3-claude-artifact-config-" }),
          ProviderInstallationGate.layer,
        ),
      ),
    );
    const harness = yield* AdapterHarness.open(adapter, {
      model: "claude-sonnet-4-6",
      cwd: home,
    });
    const thread = yield* harness.ensureThread();
    yield* thread.startTurn("Show the result.");
    assert.strictEqual(fake.controller.latestOptions()?.env?.CLAUDE_CODE_ARTIFACT, "1");
  }).pipe(Effect.provide(AdapterHarness.testLayer())),
);
