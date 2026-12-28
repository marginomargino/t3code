// fork guard: fork/97-agent-terminals
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as TerminalMcpService from "../../TerminalMcpService.ts";
import * as TerminalHandlers from "./handlers.ts";
import { TerminalToolkit } from "./tools.ts";

const layer = McpHttpServer.toolkitRegistration(TerminalToolkit, TerminalHandlers.layer).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(TerminalMcpService.layer),
  Layer.provide(McpToolkitSupport.makeMcpTestBaseLayer({ name: "mcp-terminal-guard" })),
);

it.effect("advertises the run, read, and stop tools to a Claude agent thread", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const client = {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "claude-agent", version: "1" },
    };
    const names = server.tools
      .filter(
        ({ annotations }) =>
          Context.getOrUndefined(annotations, McpSchema.EnabledWhen)?.(client) !== false,
      )
      .map(({ tool }) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining(["t3_terminal_run", "t3_terminal_read", "t3_terminal_stop"]),
    );
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("env-local"),
      requestNamespace: "terminal-guard",
      thread: {
        threadId: ThreadId.make("terminal-guard-thread"),
        providerSessionId: "terminal-guard-session",
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      },
      client: undefined,
      issuedAt: 0,
      capabilities: new Set(["orchestration"] as const),
    }),
    Effect.provide(layer),
  ),
);
