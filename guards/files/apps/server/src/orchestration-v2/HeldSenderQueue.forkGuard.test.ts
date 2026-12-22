// fork guard: fork/65-held-queue-release
import { assert, it } from "@effect/vitest";

import { Provider, Story, Thread } from "../../testkit/story/Story.ts";

it.effect("releases only the returning sender's held runs before its new message", () => {
  const story = Story.make({ name: "fork-guard-held-sender-queue" });
  const target = Thread.ref("target");
  const from = (name: string) =>
    ({
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: Thread.ref(name),
    }) as const;
  return story(
    Story.runningTurn(target, "active"),
    Story.when(
      Thread.queue(target, "lead's held message", from("lead")),
      Thread.queue(target, "other agent's held message", from("other")),
    ),
    Story.emit(Provider.turnFailed(target, { message: "Provider failed" })),
    Story.runs(target, ["failed", "queued:held", "queued:held"]),

    Story.when(
      Thread.send(target, "lead's new message", { ...from("lead"), deliveryIntent: "auto" }),
    ),
    Story.turnStarts(target, /lead.s held message/),
    Story.projection(target, ({ runs }) => {
      assert.include(runs[2], { status: "queued", queueHeld: true });
      assert.equal(runs[3]?.status, "queued");
    }),
  );
});
