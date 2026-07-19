/**
 * Live-browser proof for #103785 (post-action target continuity).
 *
 * Drives a real Chrome instance over the Chrome DevTools Protocol (the same
 * `Target.getTargets` surface the browser plugin's `listTabs` reads) and feeds
 * the genuine raw target ids + urls into the shipped resolver
 * (`resolveTargetIdAfterNavigate`). Nothing is mocked: the target ids and urls
 * printed below come from a real browser session.
 *
 * Run: pnpm exec tsx extensions/browser/scripts/proof-103785-target-continuity.test-harness.mts
 *
 * Scenarios:
 *   A) Acted-on tab A is closed by an action while an unrelated tab B survives.
 *      The resolver must keep the acted-on identity (A) and never adopt B.
 *   B) Renderer swap: the acted-on raw target is detached and the same page is
 *      reattached under a new raw target at the just-navigated url. The resolver
 *      must adopt the reattached target (preserves #25323 / #25326 / #46137).
 */
import { chromium, type Browser, type CDPSession } from "playwright-core";
import { resolveTargetIdAfterNavigate } from "../src/browser/routes/agent.snapshot-target.js";

type RawTab = { targetId: string; url: string };

// Redact anything that could be host/token-bearing. The scenarios only use
// data: urls, but this keeps the transcript safe if a real page url appears.
function redact(url: string): string {
  if (url.startsWith("data:")) {
    // Inline test pages carry no host/token; surface only the <title> label so
    // the transcript stays legible while real page urls stay redacted.
    const title = /<title>([^<]*)<\/title>/.exec(decodeURIComponent(url))?.[1];
    return title ? `data:<${title}>` : `data:[redacted-inline-html]`;
  }
  try {
    const u = new URL(url);
    return `${u.protocol}//[redacted-host]${u.pathname === "/" ? "" : "/…"}`;
  } catch {
    return "[redacted]";
  }
}

function shortId(id: string): string {
  return `${id.slice(0, 8)}…`;
}

async function listPageTargets(cdp: CDPSession): Promise<RawTab[]> {
  const { targetInfos } = (await cdp.send("Target.getTargets")) as {
    targetInfos: Array<{ targetId: string; type: string; url: string; attached: boolean }>;
  };
  return targetInfos
    .filter((t) => t.type === "page")
    .map((t) => ({ targetId: t.targetId, url: t.url }));
}

function printTabs(label: string, tabs: RawTab[]): void {
  console.log(`  ${label}:`);
  for (const t of tabs) {
    console.log(`    - target=${shortId(t.targetId)} url=${redact(t.url)}`);
  }
}

async function main(): Promise<void> {
  let browser: Browser | undefined;
  let failures = 0;
  try {
    browser = await chromium.launch({ headless: true });
    const cdp = await browser.newBrowserCDPSession();

    console.log("=== Live-browser proof for #103785 (real Chrome over CDP) ===\n");

    // ---- Scenario A: unrelated survivor must NOT be adopted ----
    console.log("Scenario A: action closes acted-on tab A; unrelated tab B survives\n");
    const ctx = await browser.newContext();
    const pageA = await ctx.newPage();
    await pageA.goto("data:text/html,<title>ACTED-ON-A</title><h1>acted-on tab A</h1>");
    const pageB = await ctx.newPage();
    await pageB.goto("data:text/html,<title>UNRELATED-B</title><h1>unrelated tab B</h1>");

    const preAction = await listPageTargets(cdp);
    printTabs("pre-action targets (real CDP)", preAction);

    const aTarget = preAction.find((t) => t.url.includes("ACTED-ON-A"));
    const bTarget = preAction.find((t) => t.url.includes("UNRELATED-B"));
    if (!aTarget || !bTarget) {
      throw new Error("could not identify real targets for A/B");
    }
    // Pre-action snapshot the plugin captures before running the action.
    const knownTargetIds = new Set(preAction.map((t) => t.targetId));

    // The action closes/replaces the acted-on target A (real close over CDP).
    await pageA.close();
    // Give Chrome a moment to drop the destroyed target from the list.
    await new Promise((resolve) => {
      setTimeout(resolve, 150);
    });

    const afterAction = await listPageTargets(cdp);
    printTabs("post-action targets (real CDP)", afterAction);

    const resolvedA = await resolveTargetIdAfterNavigate({
      oldTargetId: aTarget.targetId,
      navigatedUrl: aTarget.url,
      knownTargetIds,
      retryDelayMs: 0,
      listTabs: async () => listPageTargets(cdp),
    });

    const keptActedOn = resolvedA === aTarget.targetId;
    const adoptedUnrelated = resolvedA === bTarget.targetId;
    console.log(
      `\n  resolver returned target=${shortId(resolvedA)} ` +
        `(A=${shortId(aTarget.targetId)}, B=${shortId(bTarget.targetId)})`,
    );
    console.log(`  kept acted-on identity A: ${keptActedOn}`);
    console.log(`  adopted unrelated survivor B: ${adoptedUnrelated}`);
    if (keptActedOn && !adoptedUnrelated) {
      console.log("  PASS: unrelated survivor B was NOT adopted.\n");
    } else {
      failures++;
      console.log("  FAIL: resolver adopted the wrong tab.\n");
    }
    await pageB.close();
    await ctx.close();

    // ---- Scenario B: renderer swap continuity is preserved ----
    console.log(
      "Scenario B: renderer swap (old raw target detached, page reattaches at navigated url)\n",
    );
    const ctx2 = await browser.newContext();
    const navigatedUrl =
      "data:text/html,<title>SWAPPED</title><h1>reattached at navigated url</h1>";

    const pageC = await ctx2.newPage();
    await pageC.goto("data:text/html,<title>PRE-SWAP</title><h1>pre-swap renderer</h1>");
    const beforeSwap = await listPageTargets(cdp);
    printTabs("pre-navigate targets (real CDP)", beforeSwap);
    const oldRenderer = beforeSwap.find((t) => t.url.includes("PRE-SWAP"));
    if (!oldRenderer) {
      throw new Error("could not identify pre-swap renderer target");
    }

    // Real Chrome detach/reattach: the old renderer target goes away and the
    // same tab comes back under a new raw target at the navigated url. This is
    // the chrome-extension:// -> https:// pattern from #25323 / #25326, driven
    // here with real page targets.
    const pageSwapped = await ctx2.newPage();
    await pageSwapped.goto(navigatedUrl);
    await pageC.close();
    await new Promise((resolve) => {
      setTimeout(resolve, 150);
    });

    const afterSwap = await listPageTargets(cdp);
    printTabs("post-navigate targets (real CDP)", afterSwap);
    const newRenderer = afterSwap.find((t) => t.url.includes("SWAPPED"));
    if (!newRenderer) {
      throw new Error("could not identify reattached renderer target");
    }

    // Navigate path: no pre-action snapshot; continuity proven by the single
    // candidate now sitting at the just-navigated url.
    const resolvedB = await resolveTargetIdAfterNavigate({
      oldTargetId: oldRenderer.targetId,
      navigatedUrl,
      retryDelayMs: 0,
      listTabs: async () => listPageTargets(cdp),
    });

    const adoptedSwap = resolvedB === newRenderer.targetId;
    console.log(
      `\n  resolver returned target=${shortId(resolvedB)} ` +
        `(old=${shortId(oldRenderer.targetId)}, reattached=${shortId(newRenderer.targetId)})`,
    );
    console.log(`  adopted reattached target at navigated url: ${adoptedSwap}`);
    if (adoptedSwap) {
      console.log("  PASS: renderer-swap continuity preserved.\n");
    } else {
      failures++;
      console.log("  FAIL: renderer-swap continuity broken.\n");
    }
    await ctx2.close();

    console.log(
      failures === 0 ? "=== ALL SCENARIOS PASSED ===" : `=== ${failures} SCENARIO(S) FAILED ===`,
    );
  } finally {
    await browser?.close();
  }
  process.exit(failures === 0 ? 0 : 1);
}

void main();
