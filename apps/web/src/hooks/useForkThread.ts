import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { msg, useMessages } from "gt-react";

import { newThreadId } from "~/lib/utils";
import { waitForThreadShell } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { useStableCallback } from "./useStableCallback";

export interface ForkThreadRequest {
  readonly environmentId: EnvironmentId;
  readonly sourceThreadId: ThreadId;
  readonly sourceTitle: string;
  /** Omit to fork from the thread's latest completed run. */
  readonly runId?: RunId;
}

/** Creates the fork, waits for its shell to stream in, then opens it. Resolves to an error message, or null. */
export function useForkThread() {
  const m = useMessages();
  const navigate = useNavigate();
  const router = useRouter();
  const forkFromRun = useAtomCommand(threadEnvironment.forkFromRun, { reportFailure: false });
  const forkLatest = useAtomCommand(threadEnvironment.forkLatest, { reportFailure: false });

  return useStableCallback(async (request: ForkThreadRequest): Promise<string | null> => {
    const { environmentId, sourceThreadId, runId } = request;
    const sourcePathname = (router.state.resolvedLocation ?? router.state.location).pathname;
    const targetThreadId = newThreadId();
    const targetThreadRef = scopeThreadRef(environmentId, targetThreadId);
    const title = m(msg`${{ title: request.sourceTitle }} fork`);
    const result =
      runId === undefined
        ? await forkLatest({ environmentId, input: { sourceThreadId, targetThreadId, title } })
        : await forkFromRun({
            environmentId,
            input: { sourceThreadId, targetThreadId, runId, title },
          });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return null;
      const error = squashAtomCommandFailure(result);
      return (
        thrownErrorMessage(error, m) ??
        (runId === undefined
          ? m(msg("Failed to fork this thread."))
          : m(msg("Failed to fork this response.")))
      );
    }
    if (!(await waitForThreadShell(targetThreadRef))) {
      return m(
        msg(
          "The fork was created, but its thread data did not reach this client. Reconnect and try opening it from the sidebar.",
        ),
      );
    }
    // The source is the chat on screen; latestLocation also holds a pending navigation away from it.
    if (router.latestLocation.pathname !== sourcePathname) return null;
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(targetThreadRef),
    });
    return null;
  });
}
