// fork guard: fork/64-background-wait-prompt
import { assert, it } from "@effect/vitest";

import { CLAUDE_DEFAULT_INSTANCE_ID, makeClaudeQueryOptions } from "./ClaudeAdapter.ts";

it("tells a Claude thread how to wait for a command to finish", () => {
  const { systemPrompt } = makeClaudeQueryOptions({
    modelSelection: { instanceId: CLAUDE_DEFAULT_INSTANCE_ID, model: "claude-sonnet-4-6" },
    nativeThreadId: "background-wait-guard",
    resume: false,
    cwd: null,
    mcpServers: { "t3-code": { type: "http", url: "http://127.0.0.1/mcp" } },
  });
  const prompt =
    typeof systemPrompt === "object" && "append" in systemPrompt ? (systemPrompt.append ?? "") : "";
  assert.include(prompt, "run it in the background: it wakes you once, when it exits");
  assert.include(prompt, "call `t3_background_wait`");
});
