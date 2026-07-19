/**
 * Resolve the target OpenClaw should report after a navigation or action that
 * may have invalidated the selected raw target.
 *
 * Identity contract:
 * - The reported target must be the backend-owned identity of the page that
 *   actually executed the operation. When the old raw target survives, it is
 *   kept unchanged.
 * - A replacement is adopted only when continuity is provable:
 *     - With a pre-action snapshot (`knownTargetIds`), the acted-on page was
 *       replaced by a target that did NOT exist before the operation. Exactly
 *       one such newly-appeared target is the provable replacement. This mirrors
 *       the post-interaction navigation guard, which already distinguishes new
 *       tabs from pre-existing ones by initial target id (#46137).
 *     - Without a pre-action snapshot (the navigate path), a renderer swap is
 *       proven when exactly one candidate now sits at the URL we just navigated
 *       to: Chrome detaches the old renderer target and reattaches the same tab
 *       under a new raw target at that URL (#25323 / #25326).
 * - When continuity cannot be proven, the backend-owned acted-on identity
 *   (`oldTargetId`, possibly now stale or closed) is returned so callers require
 *   a fresh selection. Identity is NEVER inferred from a sole remaining tab,
 *   from tab ordering, or from a bare URL match against a stale pre-action URL,
 *   because an unrelated tab left open at a different URL is not the page the
 *   caller acted on and adopting it would silently redirect the next mutating
 *   action onto the wrong page.
 */
export async function resolveTargetIdAfterNavigate(opts: {
  oldTargetId: string;
  navigatedUrl: string;
  listTabs: () => Promise<Array<{ targetId: string; url: string }>>;
  retryDelayMs?: number;
  /**
   * Raw target ids observed immediately before the navigation or action. When
   * provided, only a target absent from this set can be adopted as the
   * replacement, so a pre-existing unrelated tab is never mistaken for the
   * acted-on page.
   */
  knownTargetIds?: ReadonlySet<string>;
}): Promise<string> {
  let currentTargetId = opts.oldTargetId;
  try {
    const pickReplacement = (
      tabs: Array<{ targetId: string; url: string }>,
    ): { targetId: string; shouldRetry: boolean } => {
      // Old target still present: nothing was swapped, keep the acted-on id.
      if (tabs.some((tab) => tab.targetId === opts.oldTargetId)) {
        return { targetId: opts.oldTargetId, shouldRetry: false };
      }

      const candidates = tabs.filter((tab) => tab.targetId !== opts.oldTargetId);

      // Provable continuity via backend-owned identity: the replacement is a
      // target that appeared after the operation. Never adopt a pre-existing
      // tab, so an unrelated sole remaining tab is not treated as the target.
      if (opts.knownTargetIds) {
        const appeared = candidates.filter((tab) => !opts.knownTargetIds!.has(tab.targetId));
        if (appeared.length === 1) {
          return { targetId: appeared[0]?.targetId ?? opts.oldTargetId, shouldRetry: false };
        }
        // No proven replacement yet: it may still be attaching, or the result is
        // ambiguous. Retry once, then keep the acted-on identity.
        return { targetId: opts.oldTargetId, shouldRetry: true };
      }

      // Provable renderer swap: exactly one candidate sits at the URL we just
      // navigated to. This URL match is only trusted against the just-navigated
      // URL, never a stale pre-action URL, tab order, or a sole remaining tab.
      const atNavigatedUrl = candidates.filter((tab) => tab.url === opts.navigatedUrl);
      if (atNavigatedUrl.length === 1) {
        return { targetId: atNavigatedUrl[0]?.targetId ?? opts.oldTargetId, shouldRetry: false };
      }
      return { targetId: opts.oldTargetId, shouldRetry: true };
    };

    const first = pickReplacement(await opts.listTabs());
    currentTargetId = first.targetId;
    if (first.shouldRetry) {
      await new Promise((r) => {
        setTimeout(r, opts.retryDelayMs ?? 800);
      });
      currentTargetId = pickReplacement(await opts.listTabs()).targetId;
    }
  } catch {
    // Best-effort: fall back to the pre-navigation (acted-on) targetId.
  }
  return currentTargetId;
}
