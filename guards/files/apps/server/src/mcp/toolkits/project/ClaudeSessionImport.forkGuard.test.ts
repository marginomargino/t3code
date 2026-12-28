// fork guard: fork/80-claude-session-import
import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as ThreadImportService from "../../../orchestration-v2/ThreadImportService.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const layer = McpHttpServer.layerProjectRegistration.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(Layer.merge(ThreadImportService.layer, DocumentText.layer)),
  Layer.provide(
    McpToolkitSupport.makeMcpTestBaseLayer({
      name: "claude-session-import-guard",
      providerRegistry: ProviderRegistry.layerEmpty,
    }),
  ),
);

it.effect("registers Claude session search and routes import to the session importer", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    expect(server.tools.map(({ tool }) => tool.name)).toEqual(
      expect.arrayContaining(["t3_claude_session_search", "t3_claude_session_import"]),
    );

    const initializePayload = {
      protocolVersion: "2025-06-18" as const,
      capabilities: {},
      clientInfo: { name: "claude-session-import-guard", version: "1" },
    };
    const result = yield* server
      .callTool({ name: "t3_claude_session_import", arguments: { sessionId: "missing-session" } })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("env-local"),
          requestNamespace: "client:claude-session-import-guard",
          thread: undefined,
          client: { sessionId: "test", label: "Test client", access: "full-access" },
          issuedAt: 0,
          capabilities: new Set(["orchestration"] as const),
        }),
        Effect.provideService(
          McpSchema.McpServerClient,
          McpSchema.McpServerClient.of({
            clientId: 1,
            protocolVersion: initializePayload.protocolVersion,
            clientCapabilities: initializePayload.capabilities,
            clientInfo: initializePayload.clientInfo,
            initializePayload,
            getClient: Effect.die("unused"),
          }),
        ),
      );
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({
      type: "text",
      text: expect.stringMatching(/missing-session/),
    });
  }).pipe(Effect.provide(layer)),
);
