// fork guard: fork/61-restart-session-menu
import { openCommandPalette } from "~/commandPaletteBus";
import { act } from "../../test/render";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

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

it("offers Restart agent session in the sidebar right-click menu", async () => {
  const thread = threadWithHistory("restart-sidebar", 1);
  using _environment = installGuardEnvironment([thread]);
  using _settings = settingsForTest();
  const router = await threadRouter(thread);
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const sidebarRow = screen.getByTestId("sidebar-row-card").filter({ hasText: thread.title });
  await sidebarRow.click({ button: "right" });
  await expect.element(page.getByRole("menuitem", { name: "Restart agent session" })).toBeVisible();
});

it("offers Restart agent session in the chat header menu", async () => {
  const thread = threadWithHistory("restart-header", 1);
  using _environment = installGuardEnvironment([thread]);
  using _settings = settingsForTest();
  const router = await threadRouter(thread);
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  await screen.getByRole("button", { name: `Thread actions for ${thread.title}` }).click();
  await expect.element(page.getByRole("menuitem", { name: "Restart agent session" })).toBeVisible();
});

it("offers Restart agent session in the command palette", async () => {
  const thread = threadWithHistory("restart-palette", 1);
  using _environment = installGuardEnvironment([thread]);
  using _settings = settingsForTest();
  const router = await threadRouter(thread);
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(screen.getByTestId("composer-editor")).toBeVisible();
  await act(() => openCommandPalette({ query: "restart" }));
  await expect
    .element(page.getByRole("option", { name: "Restart agent session", exact: true }).first())
    .toBeVisible();
});
