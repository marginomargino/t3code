// fork guard: fork/59-plan-mode
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { threadWithHistory } from "../../../test/fakeEnvironment";
import {
  installGuardEnvironment,
  settingsForTest,
  threadRouter,
} from "../../../test/forkGuardEnvironment";
import { render } from "../../../test/render";

it("switches Build to Plan and offers both plan mode slash commands", async () => {
  const thread = threadWithHistory("plan-mode", 1);
  using _environment = installGuardEnvironment([thread], { acceptCommands: true });
  using _settings = settingsForTest({ planModeEnabled: true });
  const router = await threadRouter(thread);
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const build = screen.getByRole("button", { name: "Default mode. Click to enter plan mode" });
  await expect.element(build).toHaveTextContent("Build");
  await build.click();
  const plan = screen.getByRole("button", {
    name: "Plan mode. Click to return to normal build mode",
  });
  await expect.element(plan).toHaveTextContent("Plan");
  await screen.getByTestId("composer-editor").click();
  await userEvent.keyboard("/");
  await expect.element(page.getByRole("option", { name: /^\/plan\b/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /^\/default\b/ })).toBeVisible();
});
