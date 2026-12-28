import { createMemoryHistory } from "@tanstack/react-router";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ShellStreamItem,
} from "@t3tools/contracts/orchestrationV2";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { FromClientEncoded, FromServerEncoded } from "effect/rpc/RpcMessage";
import * as RpcSchema from "effect/rpc/RpcSchema";
import { page } from "vite-plus/test/browser";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  fakeDriver,
  installFakeEnvironment,
  type FakeThread,
} from "./fakeEnvironment";
import { stubGlobal } from "./render";

export function settingsForTest(patch: Partial<ClientSettings> = {}): Disposable {
  const previous = getClientSettings();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    ...patch,
  });
  return { [Symbol.dispose]: () => __setClientSettingsForTests(previous) };
}

export async function threadRouter(thread: FakeThread) {
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  return router;
}

export function installGuardEnvironment(
  fixtures: readonly FakeThread[],
  options?: Parameters<typeof installFakeEnvironment>[1],
  editShell: (thread: OrchestrationV2ThreadShell) => OrchestrationV2ThreadShell = (thread) =>
    thread,
): Disposable {
  using setup = new DisposableStack();
  setup.use(installFakeEnvironment(fixtures, options));

  const origin = window.location.origin;
  const { session } = Effect.runSync(
    Effect.scoped(
      fakeDriver.connect({
        target: new PrimaryConnectionTarget({
          environmentId: ENVIRONMENT_ID,
          label: "Fork guard",
          httpBaseUrl: origin,
          wsBaseUrl: origin.replace(/^http/, "ws"),
        }),
        profile: Option.none(),
        enabled: true,
      }),
    ),
  );

  const sockets = new Set<FixtureSocket>();
  // Reuse the app fixture replies at the socket boundary so the real connection and RPC clients run.
  class FixtureSocket extends EventTarget {
    readyState: number = WebSocket.CONNECTING;
    readonly pending = new Map<string | number, Fiber.Fiber<void, unknown>>();

    constructor() {
      super();
      sockets.add(this);
      queueMicrotask(() => {
        if (this.readyState === WebSocket.CONNECTING) {
          this.readyState = WebSocket.OPEN;
          this.dispatchEvent(new Event("open"));
        }
      });
    }

    close() {
      this.readyState = WebSocket.CLOSED;
      sockets.delete(this);
      for (const fiber of this.pending.values()) Effect.runFork(Fiber.interrupt(fiber));
      this.pending.clear();
      this.dispatchEvent(new CloseEvent("close", { code: 1000, wasClean: true }));
    }

    private sendReply(reply: FromServerEncoded) {
      queueMicrotask(() => {
        if (this.readyState === WebSocket.OPEN) {
          this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(reply) }));
        }
      });
    }

    send(data: string | Uint8Array<ArrayBuffer>) {
      const frame: FromClientEncoded = JSON.parse(
        typeof data === "string" ? data : new TextDecoder().decode(data),
      );
      if (frame._tag === "Ping") {
        this.sendReply({ _tag: "Pong" });
        return;
      }
      if (frame._tag === "Interrupt") {
        const fiber = this.pending.get(frame.requestId);
        if (fiber) Effect.runFork(Fiber.interrupt(fiber));
        return;
      }
      if (frame._tag !== "Request") return;
      const rpc = WsRpcGroup.requests.get(frame.tag);
      if (!rpc) throw new Error(`Unexpected fixture RPC ${frame.tag}`);
      const decode = Schema.decodeUnknownSync(rpc.payloadSchema as Schema.Codec<unknown>);
      const handler = Reflect.get(session.client, frame.tag) as (
        input: unknown,
      ) => Effect.Effect<unknown> | Stream.Stream<unknown>;
      const result = handler(decode(frame.payload));
      const successSchema = RpcSchema.isStreamSchema(rpc.successSchema)
        ? rpc.successSchema.success
        : rpc.successSchema;
      const encode = Schema.encodeUnknownSync(successSchema as Schema.Codec<unknown>);
      const reply = Stream.isStream(result)
        ? Stream.runForEach(result, (value) =>
            Effect.sync(() => {
              const shell =
                frame.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell
                  ? (value as OrchestrationV2ShellStreamItem)
                  : null;
              const item =
                shell?.kind === "snapshot"
                  ? {
                      ...shell,
                      snapshot: {
                        ...shell.snapshot,
                        threads: shell.snapshot.threads.map(editShell),
                      },
                    }
                  : value;
              this.sendReply({ _tag: "Chunk", requestId: frame.id, values: [encode(item)] });
            }),
          )
        : Effect.map(result, (value) =>
            this.sendReply({
              _tag: "Exit",
              requestId: frame.id,
              exit: { _tag: "Success", value: encode(value) },
            }),
          );
      this.pending.set(
        frame.id,
        Effect.runFork(
          reply.pipe(Effect.ensuring(Effect.sync(() => this.pending.delete(frame.id)))),
        ),
      );
    }
  }

  const NativeSocket = window.WebSocket;
  Object.assign(FixtureSocket, {
    CONNECTING: NativeSocket.CONNECTING,
    OPEN: NativeSocket.OPEN,
    CLOSING: NativeSocket.CLOSING,
    CLOSED: NativeSocket.CLOSED,
  });
  setup.use(stubGlobal("WebSocket", FixtureSocket));
  setup.defer(() => {
    for (const socket of sockets) socket.close();
  });
  return setup.move();
}
