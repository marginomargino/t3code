// fork guard: fork/60-usage-limits
import { CODEX_PROVIDER } from "../../../test/fakeEnvironment";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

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

it("shows the provider's remaining usage in the open thread details card", async () => {
  const thread = threadWithHistory("usage-limits", 1);
  using _environment = installGuardEnvironment([thread], {
    providers: [
      {
        ...CODEX_PROVIDER,
        usageLimits: {
          checkedAt: "2026-09-03T11:00:00.000Z",
          windows: [
            {
              id: "five_hour",
              kind: "session",
              label: "Session",
              usedPercent: 38,
              resetsAt: "2026-09-03T13:00:00.000Z",
              windowDurationMins: 300,
            },
          ],
        },
      },
    ],
  });
  using _settings = settingsForTest();
  const router = await threadRouter(thread);
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const toggle = screen.getByRole("button", { name: "Toggle thread details panel" });
  await expect.element(toggle).toBeVisible();
  if (toggle.element().getAttribute("aria-pressed") !== "true") await toggle.click();
  await expect.element(page.getByRole("img", { name: /Codex.*62% left/ })).toBeVisible();
});
