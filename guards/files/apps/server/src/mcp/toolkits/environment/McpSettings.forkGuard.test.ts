// fork guard: fork/10-mcp-settings
import { expect, it } from "@effect/vitest";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpServer } from "effect/ai";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as ClientSettingsRegistry from "../../../clientSettings/ClientSettingsRegistry.ts";
import * as Keybindings from "../../../keybindings.ts";
import * as McpSignIn from "../../../mcpApps/McpSignIn.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as NativeTelemetryClient from "../../../resourceTelemetry/NativeTelemetryClient.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpSignInNotices from "../../McpSignInNotices.ts";
import * as EnvironmentHandlers from "./handlers.ts";
import { EnvironmentToolkit } from "./tools.ts";

const layer = McpHttpServer.toolkitRegistration(EnvironmentToolkit, EnvironmentHandlers.layer).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(
    Layer.mergeAll(
      ClientSettingsRegistry.layer,
      Keybindings.layer,
      HostResources.layer.pipe(Layer.provide(NativeTelemetryClient.layerTest())),
      McpSignIn.layer.pipe(
        Layer.provide(Layer.merge(McpSignInNotices.layer, McpProviderSessions.layer)),
      ),
    ),
  ),
  Layer.provide(McpToolkitSupport.makeMcpTestBaseLayer({ name: "mcp-settings-guard" })),
);

it.effect("announces both server and connected client settings tools", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    expect(server.tools.map(({ tool }) => tool.name)).toEqual(
      expect.arrayContaining([
        "t3_settings_read",
        "t3_settings_update",
        "t3_client_settings_read",
        "t3_client_settings_update",
      ]),
    );
  }).pipe(Effect.provide(layer)),
);
