import { describe, expect, it } from "vitest";
import {
  BUSINESS_TIME_ZONE,
  businessDateFromInstant,
  isBusinessDate,
  utcInstantAtBusinessDateStart,
} from "./time";

describe("business date/time conversion", () => {
  it("pins the business calendar to Hong Kong", () => {
    expect(BUSINESS_TIME_ZONE).toBe("Asia/Hong_Kong");
  });

  it("converts a UTC instant to the Hong Kong business date", () => {
    expect(businessDateFromInstant(new Date("2026-12-01T15:59:59.999Z"))).toBe(
      "2026-12-01",
    );
    expect(businessDateFromInstant(new Date("2026-12-01T16:00:00.000Z"))).toBe(
      "2026-12-02",
    );
  });

  it("converts the start of a Hong Kong business date to a UTC instant", () => {
    const start = utcInstantAtBusinessDateStart("2026-12-02");
    expect(start.toISOString()).toBe("2026-12-01T16:00:00.000Z");
    expect(businessDateFromInstant(start)).toBe("2026-12-02");
    expect(businessDateFromInstant(new Date(start.getTime() - 1))).toBe(
      "2026-12-01",
    );
  });

  it("validates calendar dates", () => {
    expect(isBusinessDate("2024-02-29")).toBe(true);
    expect(isBusinessDate("2026-02-29")).toBe(false);
  });

  it("rejects impossible business dates", () => {
    expect(() => utcInstantAtBusinessDateStart("2026-02-30")).toThrow(
      "invalid business date",
    );
  });
});
