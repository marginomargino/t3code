// fork guard: fork/53-agent-line-breaks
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

it("renders two consecutive lines in an assistant reply on separate lines", async () => {
  const initial = threadWithHistory("soft-breaks", 1);
  const thread = {
    ...initial,
    items: initial.items.map((item) =>
      item.type === "assistant_message"
        ? { ...item, text: "First reply line\nSecond reply line" }
        : item,
    ),
  };
  using _environment = installGuardEnvironment([thread]);
  using _settings = settingsForTest();
  const router = await threadRouter(thread);
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const reply = screen.getByText(/First reply line\s+Second reply line/);
  await expect.element(reply).toBeVisible();
  expect((reply.element() as HTMLElement).innerText).toBe("First reply line\nSecond reply line");
});
