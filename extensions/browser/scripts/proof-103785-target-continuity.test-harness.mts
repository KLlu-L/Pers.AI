/**
 * Live-browser proof for #103785 (post-action target continuity).
 *
 * Drives a real Chrome instance over CDP and reads operation-owned page
 * identity via `readPageTargetId` (the same `Target.getTargetInfo` surface
 * Playwright uses after navigate/act). Route code applies
 * `resolveOperationTargetOutcome`; nothing is inferred from tab lists.
 *
 * Run: pnpm exec tsx extensions/browser/scripts/proof-103785-target-continuity.test-harness.mts
 *
 * Scenarios:
 *   A) Acted-on tab A is closed by an action while unrelated tab B survives.
 *      Backend reports no operation-owned id; outcome keeps A and never adopts B.
 *   B) Renderer swap: page reattaches under a new raw target at the navigated
 *      url. Backend reports the new id; outcome adopts it (#25323 / #25326 / #46137).
 */
import { chromium, type Browser, type CDPSession } from "playwright-core";
import { readPageTargetId } from "../src/browser/pw-session.js";
import { resolveOperationTargetOutcome } from "../src/browser/routes/agent.snapshot-target.js";

type RawTab = { targetId: string; url: string };

// Redact anything that could be host/token-bearing. The scenarios only use
// data: urls, but this keeps the transcript safe if a real page url appears.
function redact(url: string): string {
  if (url.startsWith("data:")) {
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

    console.log("=== Live-browser proof for #103785 (backend-owned page identity) ===\n");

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

    await pageA.close();
    await new Promise((resolve) => {
      setTimeout(resolve, 150);
    });

    const afterAction = await listPageTargets(cdp);
    printTabs("post-action targets (real CDP)", afterAction);

    const resolvedA = resolveOperationTargetOutcome({
      actedOnTargetId: aTarget.targetId,
      operationTargetId: null,
    });

    const keptActedOn = resolvedA === aTarget.targetId;
    const adoptedUnrelated = resolvedA === bTarget.targetId;
    console.log(
      `\n  outcome target=${shortId(resolvedA)} ` +
        `(A=${shortId(aTarget.targetId)}, B=${shortId(bTarget.targetId)})`,
    );
    console.log(`  kept acted-on identity A: ${keptActedOn}`);
    console.log(`  adopted unrelated survivor B: ${adoptedUnrelated}`);
    if (keptActedOn && !adoptedUnrelated) {
      console.log("  PASS: unrelated survivor B was NOT adopted.\n");
    } else {
      failures++;
      console.log("  FAIL: outcome adopted the wrong tab.\n");
    }
    await pageB.close();
    await ctx.close();

    // ---- Scenario B: renderer swap continuity via backend page identity ----
    console.log(
      "Scenario B: renderer swap (page reattaches under new raw target at navigated url)\n",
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

    const pageSwapped = await ctx2.newPage();
    await pageSwapped.goto(navigatedUrl);
    await pageC.close();
    await new Promise((resolve) => {
      setTimeout(resolve, 150);
    });

    const afterSwap = await listPageTargets(cdp);
    printTabs("post-navigate targets (real CDP)", afterSwap);
    const operationTargetId = await readPageTargetId(pageSwapped);
    if (!operationTargetId) {
      throw new Error("backend did not report operation-owned target id for swapped page");
    }

    const resolvedB = resolveOperationTargetOutcome({
      actedOnTargetId: oldRenderer.targetId,
      operationTargetId,
    });

    const adoptedSwap = resolvedB === operationTargetId;
    console.log(
      `\n  outcome target=${shortId(resolvedB)} ` +
        `(old=${shortId(oldRenderer.targetId)}, backend=${shortId(operationTargetId)})`,
    );
    console.log(`  adopted backend-reported reattached target: ${adoptedSwap}`);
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
