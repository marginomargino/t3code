// fork guard: fork/56-waiting-color
import { expect, it } from "vite-plus/test";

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

it("shows a fuchsia Waiting status for a thread blocked on another thread", async () => {
  const thread = threadWithHistory("waiting-color", 1);
  using _environment = installGuardEnvironment([thread], undefined, (row) => ({
    ...row,
    activityRunStatus: "running",
    blockedOnThreadWait: true,
  }));
  using _settings = settingsForTest({
    sidebarWorkingShelfEnabled: false,
    sidebarRowLayout: { top: ["title", "time"], middle: [], bottom: [] },
  });
  const router = await threadRouter(thread);
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(screen.getByText(thread.title, { exact: true }).first()).toBeVisible();
  const waiting = screen.getByText(/^Waiting/);
  await expect.element(waiting).toBeVisible();
  await expect.element(waiting).toHaveClass("text-fuchsia-600", "dark:text-fuchsia-300");
});
