// Browser tests cover agent.snapshot plugin behavior.
import { describe, expect, it } from "vitest";
import { resolveOperationTargetOutcome } from "./agent.snapshot-target.js";

describe("resolveOperationTargetOutcome", () => {
  it("returns the acted-on target when the backend reports no operation-owned id", () => {
    expect(
      resolveOperationTargetOutcome({
        actedOnTargetId: "old-123",
        operationTargetId: null,
      }),
    ).toBe("old-123");
  });

  it("returns the acted-on target when the backend reports an empty operation-owned id", () => {
    expect(
      resolveOperationTargetOutcome({
        actedOnTargetId: "old-123",
        operationTargetId: "   ",
      }),
    ).toBe("old-123");
  });

  it("returns the backend operation-owned target when provided", () => {
    expect(
      resolveOperationTargetOutcome({
        actedOnTargetId: "old-123",
        operationTargetId: "fresh-456",
      }),
    ).toBe("fresh-456");
  });

  it("never adopts a tab from list inference; stale acted-on id is kept when page closes", () => {
    // Regression for #103785: after an action closes the acted-on page, route
    // code must not infer a replacement from tab lists or unrelated survivors.
    expect(
      resolveOperationTargetOutcome({
        actedOnTargetId: "acted-on-a",
        operationTargetId: undefined,
      }),
    ).toBe("acted-on-a");
  });

  it("preserves renderer-swap continuity via backend page identity", () => {
    expect(
      resolveOperationTargetOutcome({
        actedOnTargetId: "old-renderer",
        operationTargetId: "reattached-renderer",
      }),
    ).toBe("reattached-renderer");
  });
});
