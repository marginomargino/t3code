// fork guard: fork/50-thread-forks
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { ENVIRONMENT_ID, threadWithHistory } from "../../test/fakeEnvironment";
import {
  installGuardEnvironment,
  settingsForTest,
  threadRouter,
} from "../../test/forkGuardEnvironment";
import { render } from "../../test/render";

it("offers Fork thread in the sidebar right-click menu", async () => {
  const thread = threadWithHistory("fork-sidebar", 1);
  using _environment = installGuardEnvironment([thread]);
  using _settings = settingsForTest();
  const router = await threadRouter(thread);
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(screen.getByText(thread.title, { exact: true }).first()).toBeVisible();
  const row = screen.container.querySelector(`[data-sidebar-row="${ENVIRONMENT_ID}:${thread.id}"]`);
  expect(row).not.toBeNull();
  await page.elementLocator(row!).click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect.element(menu.getByRole("menuitem", { name: /^Rename/ })).toBeVisible();
  expect(menu.getByRole("menuitem", { name: "Fork thread" }).query()).not.toBeNull();
});

it("offers Fork thread in the chat header menu", async () => {
  const thread = threadWithHistory("fork-header", 1);
  using _environment = installGuardEnvironment([thread]);
  using _settings = settingsForTest();
  const router = await threadRouter(thread);
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  await screen.getByRole("button", { name: `Thread actions for ${thread.title}` }).click();
  await expect.element(page.getByRole("menuitem", { name: "Fork thread" })).toBeVisible();
});

it("indents forks beneath their parent and lets the sidebar header show them separately", async () => {
  const thread = threadWithHistory("fork-parent", 1);
  const child = threadWithHistory("fork-child", 1);
  using _environment = installGuardEnvironment([thread, child], undefined, (row) =>
    row.id === child.id
      ? {
          ...row,
          lineage: {
            rootThreadId: thread.id,
            parentThreadId: thread.id,
            relationshipToParent: "fork",
          },
        }
      : row,
  );
  using _settings = settingsForTest({ sidebarForkDisplay: "nested" });
  const router = await threadRouter(thread);
  // AppRoot owns the application router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const parent = screen.getByRole("button", { name: `${thread.title}, render`, exact: true });
  const fork = screen.getByRole("button", { name: `${child.title}, render`, exact: true });
  const parentTitle = parent.getByText(thread.title, { exact: true });
  const forkTitle = fork.getByText(child.title, { exact: true });
  const indent = () =>
    forkTitle.element().getBoundingClientRect().left -
    parentTitle.element().getBoundingClientRect().left;
  const separate = screen.getByRole("button", { name: "Show forks separately" });
  await expect.element(separate).toBeVisible();
  await expect.element(fork).toBeVisible();
  await vi.waitFor(() => {
    expect(indent()).toBeGreaterThan(5);
    expect(fork.element().getBoundingClientRect().top).toBeGreaterThan(
      parent.element().getBoundingClientRect().top,
    );
  });
  await separate.click();
  await expect
    .element(screen.getByRole("button", { name: "Show forks under parent" }))
    .toBeVisible();
  await vi.waitFor(() => expect(indent()).toBeCloseTo(0, 0));
});
