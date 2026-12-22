// fork guard: fork/55-sidebar-recent-first
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";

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

it("lists the active thread with the most recent completed activity first", async () => {
  const thread = threadWithHistory("earlier-created", 1);
  const other = threadWithHistory("later-created", 1);
  using _environment = installGuardEnvironment([thread, other], undefined, (row) =>
    row.id === thread.id
      ? {
          ...row,
          createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
          latestRunCompletedAt: DateTime.makeUnsafe("2026-03-19T00:01:00.000Z"),
        }
      : { ...row, createdAt: DateTime.makeUnsafe("2026-01-02T00:00:00.000Z") },
  );
  using _settings = settingsForTest({ sidebarWorkingShelfEnabled: false });
  const router = await threadRouter(thread);
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  await vi.waitFor(() => {
    const rows = Array.from(
      screen.container.querySelectorAll('[data-thread-item][data-sidebar-section="active"]'),
    );
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining(thread.title),
      expect.stringContaining(other.title),
    ]);
  });
});
