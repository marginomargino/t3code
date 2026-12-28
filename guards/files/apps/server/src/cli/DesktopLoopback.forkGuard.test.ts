// fork guard: fork/75-local-only-stays-loopback
// oxlint-disable effecttsgo/node-builtin-import -- the desktop bootstrap arrives on a raw file descriptor
import * as NodeFS from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { DesktopBackendBootstrap } from "@t3tools/contracts/desktopBootstrap";
import * as NetService from "@t3tools/shared/Net";

import { resolveServerConfig } from "./config.ts";

const encodeBootstrap = Schema.encodeEffect(Schema.fromJsonString(DesktopBackendBootstrap));

it.layer(NodeServices.layer)("desktop local-only exposure", (it) => {
  it.effect("keeps a local-only desktop server off the private-network listeners", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork75-guard-" });
      const filePath = yield* fs.makeTempFileScoped({ prefix: "t3-bootstrap-", suffix: ".ndjson" });
      const encoded = yield* encodeBootstrap({
        mode: "desktop",
        noBrowser: true,
        port: 4888,
        t3Home: baseDir,
        host: "127.0.0.1",
        desktopBootstrapToken: "desktop-bootstrap-token",
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      });
      yield* fs.writeFileString(filePath, `${encoded}\n`);
      const fd = yield* Effect.acquireRelease(
        Effect.sync(() => NodeFS.openSync(filePath, "r")),
        (opened) =>
          Effect.sync(() => {
            try {
              NodeFS.closeSync(opened);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "EBADF") throw error;
            }
          }),
      );

      const resolved = yield* resolveServerConfig(
        {
          mode: Option.some("desktop" as const),
          port: Option.some(4888),
          host: Option.none<string>(),
          baseDir: Option.some(baseDir),
          cwd: Option.none<string>(),
          devUrl: Option.none<URL>(),
          noBrowser: Option.none<boolean>(),
          bootstrapFd: Option.some(fd),
          autoBootstrapProjectFromCwd: Option.none<boolean>(),
          logWebSocketEvents: Option.none<boolean>(),
          tailscaleServeEnabled: Option.none<boolean>(),
          tailscaleServePort: Option.none<number>(),
          lan: Option.none<boolean>(),
        },
        Option.none(),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })), NetService.layer),
        ),
      );

      expect(resolved.host).toBe("127.0.0.1");
      expect(resolved.loopbackByDefault).toBeUndefined();
    }),
  );
});
