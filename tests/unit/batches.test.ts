import { expect, it } from "vitest";
import { isNewer } from "../../src/persistence/batches";

it("tells which report NDEX printed last, and admits when that is unclear", () => {
  expect([isNewer("2030-03-02", "2030-03-01T23:59:59"), isNewer("2030-03-01T09:00:01", "2030-03-01T09:00:00"), isNewer("2030-03-01T09:00:00", "2030-03-02")]).toEqual([true, true, false]);
  // A day without a time says nothing about another report of that day.
  expect([isNewer("2030-03-01T09:00:00", "2030-03-01"), isNewer("2030-03-01", "2030-03-01T09:00:00"), isNewer("2030-03-01", null)]).toEqual([null, null, null]);
});
