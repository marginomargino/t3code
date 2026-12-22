// fork guard: fork/70-user-shell-commands
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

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

it("enters shell mode when an enabled composer receives a leading exclamation mark", async () => {
  const thread = threadWithHistory("shell-mode", 1);
  using _environment = installGuardEnvironment([thread], {
    settings: { enableShellCommands: true },
  });
  using _settings = settingsForTest();
  const router = await threadRouter(thread);
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const editor = screen.getByTestId("composer-editor");
  const status = screen.getByText("Message mode", { exact: true });
  await expect.element(status).toBeInTheDocument();
  await editor.click();
  await userEvent.keyboard("!");
  await expect.element(screen.getByText("Shell mode", { exact: true })).toBeInTheDocument();
});
