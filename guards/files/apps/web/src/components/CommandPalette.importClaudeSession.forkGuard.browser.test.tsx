// fork guard: fork/80-claude-session-import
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

it("opens the Claude session import dialog from the command palette", async () => {
  const thread = threadWithHistory("import-claude", 1);
  using _environment = installGuardEnvironment([thread]);
  using _settings = settingsForTest();
  const router = await threadRouter(thread);
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(screen.getByTestId("composer-editor")).toBeVisible();
  await act(() => openCommandPalette({ query: "Import Claude session" }));
  await page.getByRole("option", { name: /Import Claude session/ }).click();
  await expect.element(page.getByRole("dialog", { name: "Import Claude session" })).toBeVisible();
});
