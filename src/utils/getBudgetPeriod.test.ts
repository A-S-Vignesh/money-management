import { describe, it, expect } from "vitest";
import { getPeriodRange } from "./getBudgetPeriod";

// getPeriodRange derives the [startDate, endDate] a budget is measured over.
// The transaction/budget routes now trust this server-side (the client's dates
// are ignored), so these invariants guard against a window that would silently
// mis-scope every "spent" calculation.

describe("getPeriodRange", () => {
  it.each(["Weekly", "Monthly", "Quarterly", "Yearly"] as const)(
    "%s: start is strictly before end",
    (period) => {
      const { startDate, endDate } = getPeriodRange(period);
      expect(new Date(startDate).getTime()).toBeLessThan(new Date(endDate).getTime());
    },
  );

  it("Monthly starts on day 1 and ends in the same month", () => {
    const { startDate, endDate } = getPeriodRange("Monthly");
    const start = new Date(startDate);
    const end = new Date(endDate);
    expect(start.getUTCDate()).toBe(1);
    expect(start.getUTCMonth()).toBe(end.getUTCMonth());
    expect(start.getUTCFullYear()).toBe(end.getUTCFullYear());
  });

  it("Weekly spans exactly 7 days (Monday..Sunday)", () => {
    const { startDate, endDate } = getPeriodRange("Weekly");
    const start = new Date(startDate);
    const end = new Date(endDate);
    // Monday is day 1 in getUTCDay (0 = Sunday).
    expect(start.getUTCDay()).toBe(1);
    const days = (end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24);
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7);
  });

  it("Yearly runs Jan 1 .. Dec 31", () => {
    const { startDate, endDate } = getPeriodRange("Yearly");
    const start = new Date(startDate);
    const end = new Date(endDate);
    expect(start.getUTCMonth()).toBe(0);
    expect(start.getUTCDate()).toBe(1);
    expect(end.getUTCMonth()).toBe(11);
    expect(end.getUTCDate()).toBe(31);
  });

  it("throws on an invalid period", () => {
    // @ts-expect-error — exercising the runtime guard with a bad value
    expect(() => getPeriodRange("Fortnightly")).toThrow();
  });
});
