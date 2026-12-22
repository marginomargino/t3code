// fork guard: fork/62-pinned-message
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

it("pins a rendered message and shows it in the chat banner", async () => {
  const thread = threadWithHistory("pin-message", 1);
  using _environment = installGuardEnvironment([thread]);
  using _settings = settingsForTest();
  const router = await threadRouter(thread);
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const message = screen.getByText("pin-message: question 0", { exact: true });
  await message.hover();
  await screen.getByRole("button", { name: "Pin message", exact: true }).first().click();
  const banner = screen.getByRole("region", { name: "Pinned message" });
  await expect.element(banner).toHaveTextContent("pin-message: question 0");
});
