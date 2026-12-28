// fork guard: fork/20-ai-thread-search
import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";

import { makeLazyProviderTextGeneration } from "./lazyAdapter.ts";
import type { ProviderTextGeneration, ThreadFindInput } from "./textGeneration.ts";

it.effect("loads text generation on the first semantic thread search", () =>
  Effect.gen(function* () {
    const input: ThreadFindInput = {
      cwd: "/workspace",
      description: "the chat about queue ordering",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "search-model" },
      threads: [],
    };
    const matches = [{ threadId: "queue-chat", recap: "Queue ordering", reason: "Discussed FIFO" }];
    const unused = () => Effect.die("Expected the thread search operation");
    let loads = 0;
    const lazy = yield* makeLazyProviderTextGeneration({
      driver: ProviderDriverKind.make("codex"),
      load: Effect.sync(() => {
        loads += 1;
        return {
          generateCommitMessage: unused,
          generatePrContent: unused,
          generateBranchName: unused,
          generateThreadTitle: unused,
          generateReviewGuide: unused,
          generateTranscriptionPostProcessing: unused,
          findThreads: (received) => {
            assert.deepStrictEqual(received, input);
            return Effect.succeed({ matches });
          },
        } satisfies ProviderTextGeneration;
      }),
    });
    assert.strictEqual(loads, 0);
    assert.deepStrictEqual(yield* lazy.findThreads(input), { matches });
    assert.strictEqual(loads, 1);
  }),
);
