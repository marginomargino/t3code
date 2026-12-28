// fork guard: fork/20-ai-thread-search
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import { answerRpc } from "../../test/fakeEnvironment";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { threadWithHistory } from "../../test/fakeEnvironment";
import {
  installGuardEnvironment,
  settingsForTest,
  threadRouter,
} from "../../test/forkGuardEnvironment";
import { render } from "../../test/render";

it("searches thread history by description when Shift+Tab is pressed in sidebar search", async () => {
  const thread = threadWithHistory("ai-find", 1);
  using _environment = installGuardEnvironment([thread]);
  using _settings = settingsForTest();
  using _search = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.findThreadsByDescription,
    () => Effect.never,
  );
  const router = await threadRouter(thread);
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const search = screen.getByRole("combobox", { name: "Search threads" });
  await expect.element(screen.getByTestId("composer-editor")).toBeVisible();
  await search.fill("where we discussed sidebar layout");
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect
    .element(page.getByText(/AI search: where we discussed sidebar layout/))
    .toBeVisible();
});
