// fork guard: fork/30-t3000-branding
import * as NodeFS from "node:fs";
import { expect, it } from "vite-plus/test";

import { APP_BASE_NAME } from "./branding";

const read = (path: string) =>
  NodeFS.readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

it("the web and desktop apps are called T3000", () => {
  expect(APP_BASE_NAME).toBe("T3000");
  expect(read("apps/web/index.html")).toContain("<title>T3000</title>");
  expect(read("apps/web/vite.config.ts")).toContain('baseName: "T3000"');
  expect(JSON.parse(read("apps/web/public/manifest.webmanifest"))).toMatchObject({
    name: "T3000",
    short_name: "T3000",
  });
  expect(JSON.parse(read("apps/desktop/package.json")).productName).toBe("T3000");
  expect(read("apps/desktop/src/app/DesktopEnvironment.ts")).toContain(
    'const APP_BASE_NAME = "T3000"',
  );
});

it("the production icon has the indigo background", () => {
  expect(JSON.parse(read("assets/prod/app-icon.icon/icon.json")).fill.solid).toBe(
    "display-p3:0.22000,0.18500,0.81000,1.00000",
  );
});
