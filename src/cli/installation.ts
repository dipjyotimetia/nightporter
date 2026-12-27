import { accessSync, constants, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import type { Config } from "../core/config.js";
import { buildReport, packaging } from "../core/version.js";
import { loadUi } from "../http/ui/static.js";
import { appArmorRestricts } from "../tools/sandbox.js";
import { errorMessage } from "../util/errors.js";

interface BrowserCheck {
  enabled: boolean;
  ok: boolean;
  executable?: string;
  source?: "BROWSER_EXECUTABLE" | "playwright";
  problem?: string;
}

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The program Playwright starts. Without a window that is its headless shell, a download of its own
 * and the only one in our image, while executablePath() always names the full Chromium: FULL is
 * <downloads>/chromium-<revision>/..., beside <downloads>/chromium_headless_shell-<revision>/<platform>/.
 */
export function launchedBrowser(full: string, headless: boolean): string | undefined {
  if (!headless) return existsSync(full) ? full : undefined;
  const [, downloads, revision] = /^(.*)[\\/]chromium-(\d+)[\\/]/.exec(full) ?? [];
  if (downloads === undefined || revision === undefined) return existsSync(full) ? full : undefined;
  const shell = path.join(downloads, `chromium_headless_shell-${revision}`);
  if (!existsSync(shell)) return undefined;
  return readdirSync(shell)
    .flatMap((platform) =>
      ["chrome-headless-shell", "headless_shell", "chrome-headless-shell.exe"].map((name) =>
        path.join(shell, platform, name),
      ),
    )
    .find((file) => existsSync(file));
}

const missingBrowser = () =>
  packaging() === "container"
    ? "Chromium is not in this image. Use the image without -nobrowser in its tag, or set BROWSER=false."
    : "Chromium is not installed. Set BROWSER_EXECUTABLE to a Chromium or Chrome binary, run `bunx playwright-core install chromium`, or set BROWSER=false.";

/** Whether the browser tools can launch Chromium, without launching it. */
async function checkBrowser(
  config: Pick<Config, "browser" | "browserExecutable" | "browserHeadless">,
): Promise<BrowserCheck> {
  if (!config.browser) return { enabled: false, ok: true };
  if (config.browserExecutable) {
    const ok = executable(config.browserExecutable);
    return {
      enabled: true,
      ok,
      executable: config.browserExecutable,
      source: "BROWSER_EXECUTABLE",
      ...(ok ? {} : { problem: "BROWSER_EXECUTABLE is not an executable file" }),
    };
  }
  try {
    const { chromium } = await import("playwright-core");
    const full = chromium.executablePath();
    const file = launchedBrowser(full, config.browserHeadless);
    if (file) return { enabled: true, ok: true, executable: file, source: "playwright" };
    return { enabled: true, ok: false, executable: full, source: "playwright", problem: missingBrowser() };
  } catch (error) {
    return { enabled: true, ok: false, problem: `playwright-core unavailable: ${errorMessage(error)}` };
  }
}

function uiSummary(config: Config) {
  const ui = loadUi(config);
  return { source: ui.kind, assets: ui.bundle?.assets.size ?? 0 };
}

/**
 * Packaging and host prerequisites for doctor: how this build was shipped, where
 * the dashboard comes from, and the optional programs the runtime looks for.
 */
export async function installationDoctor(config: Config) {
  const git = Bun.which("git");
  return {
    ...buildReport(),
    ui: config.enableUi ? uiSummary(config) : "disabled",
    browser: await checkBrowser(config),
    git: git
      ? { ok: true, path: git }
      : { ok: false, problem: "git not found: checkpoints and rollback are unavailable" },
    ripgrep: Bun.which("rg") ?? null,
    bubblewrap: Bun.which("bwrap") ?? null,
    appArmorRestricts: appArmorRestricts(),
    docker: Bun.which("docker") ?? null,
  };
}
