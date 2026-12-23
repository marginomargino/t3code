// fork guard: fork/74-thread-groups-in-order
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

it("places an Active group by its latest member activity and preserves member order", async () => {
  const recent = threadWithHistory("recent-ungrouped", 1);
  const older = threadWithHistory("older-ungrouped", 1);
  const firstMember = threadWithHistory("first-group-member", 1);
  const secondMember = threadWithHistory("second-group-member", 1);
  const group = { id: "release-work", name: "Release work" };

  const completedAt = new Map([
    [firstMember.id, "2026-03-18T00:00:00.000Z"],
    [older.id, "2026-03-20T00:00:00.000Z"],
    [secondMember.id, "2026-03-22T00:00:00.000Z"],
    [recent.id, "2026-03-24T00:00:00.000Z"],
  ]);
  using _environment = installGuardEnvironment(
    [older, secondMember, recent, firstMember],
    { settings: { threadGroupsEnabled: true } },
    (row) => ({
      ...row,
      createdAt: DateTime.makeUnsafe(
        row.id === secondMember.id ? "2026-03-11T00:00:00.000Z" : "2026-03-10T00:00:00.000Z",
      ),
      latestRunCompletedAt: DateTime.makeUnsafe(completedAt.get(row.id)!),
      group: row.id === firstMember.id || row.id === secondMember.id ? group : null,
    }),
  );
  using _settings = settingsForTest({ sidebarWorkingShelfEnabled: true });
  const router = await threadRouter(recent);
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });

  await vi.waitFor(() => {
    const rows = Array.from(
      screen.container.querySelectorAll(
        `[data-thread-item][data-sidebar-section="active"], [data-sidebar-row="group:active:${group.id}"]`,
      ),
    );
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining(recent.title),
      expect.stringContaining(group.name),
      expect.stringContaining(firstMember.title),
      expect.stringContaining(secondMember.title),
      expect.stringContaining(older.title),
    ]);
  });
});
