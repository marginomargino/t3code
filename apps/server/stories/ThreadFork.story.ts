import { assert, describe, it } from "@effect/vitest";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Checkpoint } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";

describe("Spec: Thread Fork, Side Chats & Merge Back", () => {
  const story = Story.make({ name: "thread-fork", threadGroupsEnabled: true });

  it.effect(
    "resolves an idle fork with native Provider.forkThread on first dispatch and groups both threads",
    () => {
      const parent = Thread.ref("native-fork-parent");
      const child = Thread.ref("native-fork-child");
      return story(
        Story.runningTurn(parent, "initial exploration"),
        Story.emit(Provider.assistantMessage(parent, "Explored the repo")),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.fork(parent, child, { title: "Branch experiment" })),
        Story.projection(parent, (p) => {
          assert.isNotNull(p.thread.group);
        }),
        Story.projection(child, (p) => {
          assert.isNotNull(p.thread.group);
        }),

        // First turn in the fork invokes native forkThread before startTurn.
        Story.when(Thread.send(child, "try alternative approach")),
        Story.call(Provider.forkThread, { threadId: child }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(child, "try alternative approach"),
        Story.emit(Provider.turnCompleted(child)),
        Story.runs(child, ["completed"]),
      );
    },
  );

  it.effect("forks from the last finished turn after cancelling a queued follow-up", () => {
    const parent = Thread.ref("finished-fork-parent");
    const child = Thread.ref("finished-fork-child");
    let sourceRunId: RunId | undefined;
    return story(
      Story.runningTurn(parent, "initial exploration"),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.send(parent, "continue exploring")),
      Story.turnStarts(parent, "continue exploring"),
      Story.when(Thread.queue(parent, "never start this"), Thread.cancelQueued(parent)),
      Story.emit(Provider.turnFailed(parent, { message: "provider disconnected" })),
      Story.runs(parent, ["completed", "failed", "cancelled"]),
      Story.projection(parent, (p) => {
        sourceRunId = p.runs.find((run) => run.status === "failed")?.id;
        assert.isDefined(sourceRunId);
      }),
      Story.when(Thread.fork(parent, child)),
      Story.projection(child, (p) => {
        assert.deepInclude(p.contextTransfers[0]?.sourcePoint, {
          threadId: parent,
          runId: sourceRunId,
        });
      }),
    );
  });

  it.effect(
    "continues a portable fork with source history when the provider cannot fork natively",
    () => {
      const portableStory = Story.make({
        name: "portable-fork",
        providers: {
          codex: {
            driver: "codex",
            capabilities: {
              threads: { canForkThread: false, canForkFromTurn: false },
            },
          },
        },
      });
      const parent = Thread.ref("portable-parent");
      const child = Thread.ref("portable-child");
      const side = Thread.ref("portable-side");
      return portableStory(
        Story.runningTurn(parent, "base context"),
        Story.emit(Provider.assistantMessage(parent, "PARENT_DISCOVERY_42")),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.fork(parent, child, { title: "Portable fork" })),
        Story.when(Thread.send(child, "build on discovery")),

        // No Provider.forkThread call; startTurn carries the source thread's history inline and
        // points omitted items at the fork, which still shows them once the source is deleted.
        Story.turnStarts(
          child,
          /t3_thread_read\(\{threadId:"thread:portable-child"[\s\S]*PARENT_DISCOVERY_42[\s\S]*build on discovery/,
        ),
        Story.emit(Provider.turnCompleted(child)),
        Story.runs(child, ["completed"]),

        Story.when(Thread.fork(parent, side, { sideChat: true })),
        Story.when(Thread.send(side, "side question")),
        Story.turnStarts(
          side,
          /t3_thread_read\(\{threadId:"thread:portable-side"[\s\S]*PARENT_DISCOVERY_42[\s\S]*side question/,
        ),
      );
    },
  );

  it.effect("a side chat in a new fork lists every short command that fits its digest", () => {
    const parent = Thread.ref("side-digest-parent");
    const child = Thread.ref("side-digest-child");
    const side = Thread.ref("side-digest-side");
    return story(
      Story.runningTurn(parent, "run every step"),
      ...Array.from({ length: 257 }, (_, index) =>
        Story.emit(
          Provider.commandItem(parent, {
            id: `side-digest-${index}`,
            command: `step ${index}`,
            status: "completed",
          }),
        ),
      ),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.fork(parent, child, { title: "Fork" })),
      Story.when(Thread.send(child, "keep going")),
      Story.call(Provider.forkThread, { threadId: child }),
      Story.succeed(Provider.forkThread),
      Story.turnStarts(child, "keep going"),
      // The fork has no finished run yet, so the side chat reads what the fork inherited.
      Story.when(Thread.fork(child, side, { sideChat: true })),
      Story.when(Thread.send(side, "side question")),
      Story.turnStarts(side, /- Command: step 0\n[\s\S]*step 256\n[\s\S]*side question/),
    );
  });

  it.effect("leaves PR watching on the parent when a thread is forked", () => {
    const parent = Thread.ref("fork-pr-parent");
    const child = Thread.ref("fork-pr-child");
    return story(
      Story.when(Thread.create(parent)),
      Story.when(Thread.watchPr(parent, 99)),
      Story.when(Thread.send(parent, "work on PR")),
      Story.turnStarts(parent, "work on PR"),
      Story.emit(Provider.turnCompleted(parent)),

      Story.when(Thread.fork(parent, child, { title: "Fork without watch" })),
      Story.projection(parent, (p) => {
        const watched = (p.thread.pullRequests ?? []).filter((link) => link.watch !== undefined);
        assert.equal(watched.length, 1);
      }),
      Story.projection(child, (p) => {
        const watched = (p.thread.pullRequests ?? []).filter((link) => link.watch !== undefined);
        assert.deepEqual(watched, []);
      }),
    );
  });

  it.effect("starts a fork's first task in a new worktree from the fork point's snapshot", () => {
    const parent = Thread.ref("worktree-fork-parent");
    const child = Thread.ref("worktree-fork-child");
    const sideChat = Thread.ref("worktree-fork-side-chat");
    const model = { instanceId: ProviderInstanceId.make("codex"), model: "fork-model" };
    let snapshotRef: string | undefined;
    return story(
      Story.runningTurn(parent, "explore"),
      Story.emit(Provider.turnCompleted(parent)),
      Story.projection(parent, (p) => {
        const run = p.runs.at(-1);
        snapshotRef = p.checkpoints.find(
          (checkpoint) => checkpoint.runId === run?.id && checkpoint.status === "ready",
        )?.ref;
        assert.match(
          snapshotRef ?? "",
          /^refs\/t3\/orchestration-v2\/checkpoints\/.+\/ordinal\/\d+$/,
        );
      }),
      Story.when(
        Thread.fork(parent, child, {
          modelSelection: model,
          message: { text: "try the other approach", worktree: true },
        }),
      ),
      Story.projection(child, (p) => {
        assert.isNull(p.thread.worktreePath);
        assert.isNull(p.thread.branch);
        assert.deepEqual(p.thread.modelSelection, model);
        assert.equal(p.thread.providerInstanceId, model.instanceId);
        assert.equal(p.runs.length, 1);
        assert.equal(p.runs[0]?.status, "preparing");
        assert.deepEqual(p.runs[0]?.workspacePreparation, {
          type: "worktree",
          baseRef: snapshotRef!,
          startFromOrigin: false,
        });
      }),
      // Once its worktree is ready, the fork's turn starts from the source's native thread.
      Story.when(Thread.settlePrepared(child, "release")),
      Story.call(Provider.forkThread, { threadId: child }),
      Story.succeed(Provider.forkThread),
      Story.turnStarts(child, "try the other approach"),
      Story.emit(Provider.turnCompleted(child)),
      Story.runs(child, ["completed"]),
      Story.when(
        Thread.fork(parent, sideChat, {
          sideChat: true,
          message: { text: "side question", worktree: true },
        }),
      ),
      Story.rejected("OrchestratorDispatchError", /side chat shares its parent's checkout/),
    );
  });

  it.effect("starts a fork's first task at once when it needs no new worktree", () => {
    const parent = Thread.ref("task-fork-parent");
    const child = Thread.ref("task-fork-child");
    return story(
      Story.runningTurn(parent, "explore"),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.fork(parent, child, { message: { text: "continue here" } })),
      Story.call(Provider.forkThread, { threadId: child }),
      Story.succeed(Provider.forkThread),
      Story.turnStarts(child, "continue here"),
      Story.emit(Provider.turnCompleted(child)),
      Story.runs(child, ["completed"]),
    );
  });

  it.effect("keeps a native fork's history when its failed worktree is retried", () => {
    const parent = Thread.ref("failed-prep-native-parent");
    const child = Thread.ref("failed-prep-native-child");
    return story(
      Story.runningTurn(parent, "explore"),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(
        Thread.fork(parent, child, { message: { text: "parallel work", worktree: true } }),
      ),
      Story.when(Thread.settlePrepared(child, "fail")),
      // A message waits for the worktree instead of starting without the fork's history.
      Story.when(Thread.send(child, "try again here")),
      Story.runs(child, ["failed", "queued:held"]),
      Story.when(Thread.settlePrepared(child, "retry")),
      Story.when(Thread.settlePrepared(child, "release")),
      Story.call(Provider.forkThread, { threadId: child }),
      Story.succeed(Provider.forkThread),
      Story.turnStarts(child, "parallel work"),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(child, "try again here"),
    );
  });

  it.effect("keeps a portable fork's history when its failed worktree is retried", () => {
    const portableStory = Story.make({
      name: "failed-prep-portable-fork",
      providers: {
        codex: {
          driver: "codex",
          capabilities: { threads: { canForkThread: false, canForkFromTurn: false } },
        },
      },
    });
    const parent = Thread.ref("failed-prep-portable-parent");
    const child = Thread.ref("failed-prep-portable-child");
    return portableStory(
      Story.runningTurn(parent, "base context"),
      Story.emit(Provider.assistantMessage(parent, "PARENT_DISCOVERY_77")),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(
        Thread.fork(parent, child, { message: { text: "parallel work", worktree: true } }),
      ),
      Story.when(Thread.settlePrepared(child, "fail")),
      Story.when(Thread.send(child, "try again here")),
      Story.runs(child, ["failed", "queued:held"]),
      Story.when(Thread.settlePrepared(child, "retry")),
      Story.when(Thread.settlePrepared(child, "release")),
      Story.turnStarts(child, /PARENT_DISCOVERY_77[\s\S]*parallel work/),
    );
  });

  it.effect("refuses a worktree fork when the fork point has no ready snapshot", () => {
    const failedCaptureStory = Story.make({
      name: "fork-without-snapshot",
      // Every snapshot reads as a failed capture.
      wrapProjectionStore: (store) => ({
        ...store,
        getThreadRecords: (threadId, fields, filter) =>
          store.getThreadRecords(threadId, fields, filter).pipe(
            Effect.map((records) => {
              const { checkpoints } = records as {
                readonly checkpoints?: ReadonlyArray<OrchestrationV2Checkpoint>;
              };
              return checkpoints === undefined
                ? records
                : ({
                    ...records,
                    checkpoints: checkpoints.map((checkpoint) => ({
                      ...checkpoint,
                      status: "error" as const,
                    })),
                  } as typeof records);
            }),
          ),
      }),
    });
    const parent = Thread.ref("snapshotless-fork-parent");
    const child = Thread.ref("snapshotless-fork-child");
    return failedCaptureStory(
      Story.runningTurn(parent, "explore"),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(
        Thread.fork(parent, child, { message: { text: "parallel work", worktree: true } }),
      ),
      Story.rejected("OrchestratorDispatchError", /no ready file snapshot/),
    );
  });

  it.effect(
    "closes only unused side chats, cascades parent deletion, and refuses forks of deleted parents",
    () => {
      const parent = Thread.ref("side-chat-parent");
      const unused = Thread.ref("side-chat-unused");
      const used = Thread.ref("side-chat-used");
      const orphan = Thread.ref("side-chat-orphan");
      const fork = Thread.ref("side-chat-fork");
      return story(
        Story.runningTurn(parent, "parent work"),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.fork(parent, unused, { sideChat: true })),
        Story.when(Thread.fork(parent, used, { sideChat: true })),
        Story.when(Thread.send(used, "quick side question")),
        Story.call(Provider.forkThread, { threadId: used }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(used, /quick side question/),
        Story.emit(Provider.assistantMessage(used, "Side answer")),
        Story.emit(Provider.turnCompleted(used)),
        Story.when(Thread.fork(used, fork)),
        Story.projection(fork, (p) => {
          assert.deepInclude(p.thread.forkedFrom, { type: "run", threadId: used });
          assert.isTrue(p.visibleTurnItems.some((item) => item.sourceThreadId === used));
        }),

        // onlyIfUnused deletes the unused side chat and keeps the used one.
        Story.when(Thread.delete(unused, { onlyIfUnused: true })),
        Story.when(Thread.delete(used, { onlyIfUnused: true })),
        Story.projection(unused, (p) => assert.isNotNull(p.thread.deletedAt)),
        Story.projection(used, (p) => assert.isNull(p.thread.deletedAt)),

        // Deleting the parent cascades deletion to its side chats, unloads both threads, and refuses new forks.
        Story.when(Thread.delete(parent)),
        Story.call(Provider.unloadThread, { threadId: parent }),
        Story.succeed(Provider.unloadThread),
        Story.call(Provider.unloadThread, { threadId: used }),
        Story.succeed(Provider.unloadThread),
        Story.projection(used, (p) => assert.isNotNull(p.thread.deletedAt)),
        Story.projection(fork, (p) => assert.isNull(p.thread.deletedAt)),
        Story.when(Thread.fork(parent, orphan, { sideChat: true })),
        Story.rejected("OrchestratorDispatchError", /was deleted/),
      );
    },
  );

  it.effect(
    "archives and stops side chats when the parent archives, and restores only those on unarchive",
    () => {
      const parent = Thread.ref("archive-parent");
      const side = Thread.ref("archive-side");
      const archivedEarlier = Thread.ref("archive-earlier");
      return story(
        Story.runningTurn(parent, "parent work"),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.fork(parent, side, { sideChat: true })),
        Story.when(Thread.fork(parent, archivedEarlier, { sideChat: true })),
        Story.when(Thread.archive(archivedEarlier)),
        Story.advance("1 second"),

        Story.when(Thread.send(side, "long side run")),
        Story.call(Provider.forkThread, { threadId: side }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(side, /long side run/),
        Story.when(Thread.queue(side, "queued side follow-up")),

        // Archiving parent interrupts, cancels queued work, detaches sessions, and archives its active side chat.
        Story.when(Thread.archive(parent)),
        Story.call(Provider.interruptTurn, { threadId: side, requestRuntimeRestart: true }),
        Story.succeed(Provider.interruptTurn),
        Story.emit(Provider.turnInterrupted(side)),
        Story.call(Provider.unloadThread, { threadId: parent }),
        Story.succeed(Provider.unloadThread),
        Story.call(Provider.unloadThread, { threadId: side }),
        Story.succeed(Provider.unloadThread),
        Story.projection(side, (p) => {
          assert.isNotNull(p.thread.archivedAt);
          assert.equal(p.runs[0]?.status, "interrupted");
          assert.equal(p.runs[1]?.status, "cancelled");
          assert.isEmpty(p.providerSessions);
        }),

        // Unarchiving parent restores the cascaded side chat without reopening one archived earlier.
        Story.when(Thread.unarchive(parent)),
        Story.projection(side, (p) => assert.isNull(p.thread.archivedAt)),
        Story.projection(archivedEarlier, (p) => assert.isNotNull(p.thread.archivedAt)),
      );
    },
  );

  it.effect(
    "merges a fork's delta back into the parent's next turn and refuses conflicting pending merges",
    () => {
      const parent = Thread.ref("merge-parent");
      const fork = Thread.ref("merge-fork");
      const sibling = Thread.ref("merge-sibling");
      return story(
        Story.runningTurn(parent, "start feature"),
        Story.emit(Provider.assistantMessage(parent, "Base implementation")),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.fork(parent, fork, { title: "Spike A" })),
        Story.when(Thread.fork(parent, sibling, { title: "Spike B" })),
        Story.when(Thread.send(fork, "prototype optimization")),
        Story.call(Provider.forkThread, { threadId: fork }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(fork, "prototype optimization"),
        Story.emit(Provider.assistantMessage(fork, "FORK_BENCHMARK_2X_FASTER")),
        Story.emit(Provider.turnCompleted(fork)),

        Story.when(Thread.send(sibling, "second prototype")),
        Story.call(Provider.forkThread, { threadId: sibling }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(sibling, "second prototype"),
        Story.emit(Provider.assistantMessage(sibling, "SIBLING_RESULT")),
        Story.emit(Provider.turnCompleted(sibling)),

        // Queue fork's merge-back; a second sibling cannot merge until the pending transfer is consumed.
        Story.when(Thread.mergeBack(fork, parent)),
        Story.when(Thread.mergeBack(sibling, parent)),
        Story.rejected("OrchestratorDispatchError", /already has pending context/),

        // Parent's next turn consumes the merged delta once; subsequent turns do not re-inject it.
        Story.when(Thread.send(parent, "apply merged findings")),
        Story.turnStarts(parent, /FORK_BENCHMARK_2X_FASTER[\s\S]*apply merged findings/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.send(parent, "follow up without re-merge")),
        Story.turnStarts(parent, "follow up without re-merge"),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect("only carries the final reply when merging sibling forks by final reply", () => {
    const parent = Thread.ref("reply-merge-parent");
    const fork = Thread.ref("reply-merge-fork");
    const sibling = Thread.ref("reply-merge-sibling");
    return story(
      Story.runningTurn(parent, "start feature"),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.fork(parent, fork, { title: "Spike A" })),
      Story.when(Thread.fork(parent, sibling, { title: "Spike B" })),
      ...(
        [
          [fork, "prototype optimization", "FORK_BENCHMARK_2X_FASTER"],
          [sibling, "second prototype", "SIBLING_RESULT"],
        ] as const
      ).flatMap(([child, prompt, reply]) => [
        Story.when(Thread.send(child, prompt)),
        Story.call(Provider.forkThread, { threadId: child }),
        Story.succeed(Provider.forkThread),
        ...Story.turnStarts(child, prompt),
        Story.emit(Provider.assistantMessage(child, reply)),
        Story.emit(Provider.turnCompleted(child)),
        Story.when(Thread.mergeBack(child, parent, { finalReplyOnly: true })),
        Story.when(Thread.send(parent, "apply merged findings")),
        ...Story.turnStarts(parent, new RegExp(reply + "[\\s\\S]*apply merged findings")),
        Story.emit(Provider.turnCompleted(parent)),
      ]),
      Story.projection(parent, (p) => {
        const merges = p.contextTransfers.filter((transfer) => transfer.type === "merge_back");
        assert.deepEqual(
          merges.map((transfer) => [transfer.sourceThreadId, transfer.status]),
          [
            [fork, "consumed"],
            [sibling, "consumed"],
          ],
        );
        assert.deepEqual(
          p.turnItems.flatMap((item) => (item.type === "merge_back" ? [item.sourceThreadId] : [])),
          [fork, sibling],
        );
        const handoffs = merges.map((transfer) =>
          p.contextHandoffs.find((handoff) => handoff.transferId === transfer.id),
        );
        assert.deepEqual(
          handoffs.map((handoff) =>
            handoff?.history?.messages.map((message) => [message.role, message.text]),
          ),
          [[["assistant", "FORK_BENCHMARK_2X_FASTER"]], [["assistant", "SIBLING_RESULT"]]],
        );
        for (const [handoff, source, prompt] of [
          [handoffs[0], fork, "prototype optimization"],
          [handoffs[1], sibling, "second prototype"],
        ] as const) {
          assert.isDefined(handoff);
          assert.include(handoff.summaryText, source);
          assert.include(handoff.summaryText, "t3_thread_read");
          assert.notInclude(handoff.summaryText, prompt);
        }
      }),
    );
  });

  it.effect(
    "keeps a fork's inherited history visible after the source rolls back, and excludes turns rewound before the fork",
    () => {
      const source = Thread.ref("fork-rollback-source");
      const forkBeforeRollback = Thread.ref("fork-before-rollback");
      const forkAfterRollback = Thread.ref("fork-after-rollback");
      const visibleAssistantTexts = (
        items: ReadonlyArray<{ readonly item: { readonly type: string; readonly text?: string } }>,
      ) =>
        items.flatMap(({ item }) =>
          item.type === "assistant_message" && typeof item.text === "string" ? [item.text] : [],
        );
      return story(
        Story.runningTurn(source, "turn 1"),
        Story.emit(Provider.assistantMessage(source, "Keep me")),
        Story.emit(Provider.turnCompleted(source)),

        Story.when(Thread.send(source, "turn 2")),
        Story.turnStarts(source, "turn 2"),
        Story.emit(Provider.assistantMessage(source, "Will be rewound")),
        Story.emit(Provider.turnCompleted(source)),

        // Fork while turn 2 is still active on the source.
        Story.when(Thread.fork(source, forkBeforeRollback, { title: "Before rollback" })),
        Story.projection(forkBeforeRollback, (p) => {
          assert.deepEqual(visibleAssistantTexts(p.visibleTurnItems), [
            "Keep me",
            "Will be rewound",
          ]);
        }),

        // Rewind source back to turn 1. The earlier fork keeps turn 2; a later fork excludes it.
        Story.when(Thread.rollback(source, 1, { restoreFiles: false })),
        Story.call(Provider.rollbackThread, { threadId: source }),
        Story.succeed(Provider.rollbackThread),

        Story.projection(source, (p) => {
          assert.deepEqual(visibleAssistantTexts(p.visibleTurnItems), ["Keep me"]);
        }),
        Story.projection(forkBeforeRollback, (p) => {
          assert.deepEqual(visibleAssistantTexts(p.visibleTurnItems), [
            "Keep me",
            "Will be rewound",
          ]);
        }),

        Story.when(Thread.fork(source, forkAfterRollback, { title: "After rollback" })),
        Story.projection(forkAfterRollback, (p) => {
          assert.deepEqual(visibleAssistantTexts(p.visibleTurnItems), ["Keep me"]);
        }),
      );
    },
  );
});

describe("Regressions: Fork Recovery", () => {
  const codexModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
  const story = Story.make({
    name: "fork-regressions",
    defaultModel: codexModel,
    providers: { codex: { driver: "codex" } },
  });

  it.effect(
    "[#27709] falls back to a fresh session with source history when native forkThread fails",
    () => {
      const parent = Thread.ref("fork-fallback-parent");
      const child = Thread.ref("fork-fallback-child");
      return story(
        Story.runningTurn(parent, "gather requirements"),
        Story.emit(Provider.assistantMessage(parent, "REQUIREMENT_ALPHA")),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.fork(parent, child, { title: "Resilient fork" })),
        Story.when(Thread.send(child, "implement alpha")),

        // Native fork fails across all retries because the source session is gone; server falls back with inline history.
        ...Array.from({ length: 4 }, () => [
          Story.call(Provider.forkThread, { threadId: child }),
          Story.fail(Provider.forkThread, Provider.forkError("native session expired")),
          Story.advance("1 second"),
        ]).flat(),
        Story.call(Provider.forkThread, { threadId: child }),
        Story.fail(Provider.forkThread, Provider.forkError("native session expired")),
        Story.turnStarts(child, /REQUIREMENT_ALPHA[\s\S]*implement alpha/),
        Story.emit(Provider.turnCompleted(child)),
        Story.runs(child, ["completed"]),
      );
    },
  );
});
