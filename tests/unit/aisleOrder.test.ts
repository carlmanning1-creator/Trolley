import { describe, expect, it } from "vitest";
import { applyOwnOrder, moveAisleId } from "@/lib/aisleOrder";
import type { AisleRow } from "@/lib/types";

const t = "2026-12-01T00:00:00.000Z";
const aisle = (id: string): AisleRow => ({ id, household_id: "h", name: id, icon: "", sort_order: 0, deleted_at: null, created_at: t, updated_at: t });
const usual = ["veg", "bakery", "deli", "meat", "dairy"].map(aisle);
const names = (a: AisleRow[]) => a.map((x) => x.id);

describe("your own aisle order", () => {
  it("leaves the usual order alone until you set one", () => {
    expect(names(applyOwnOrder(usual, undefined))).toEqual(["veg", "bakery", "deli", "meat", "dairy"]);
    expect(names(applyOwnOrder(usual, []))).toEqual(["veg", "bakery", "deli", "meat", "dairy"]);
  });

  it("follows your order", () => {
    expect(names(applyOwnOrder(usual, ["bakery", "veg", "dairy", "deli", "meat"]))).toEqual(["bakery", "veg", "dairy", "deli", "meat"]);
  });

  it("slots a new aisle in after the one it usually follows", () => {
    const withNew = [...usual.slice(0, 2), aisle("new"), ...usual.slice(2)];
    expect(names(applyOwnOrder(withNew, ["dairy", "bakery", "veg", "deli", "meat"]))).toEqual(["dairy", "bakery", "new", "veg", "deli", "meat"]);
    expect(names(applyOwnOrder([aisle("first"), ...usual], ["dairy", "veg", "bakery", "deli", "meat"]))[0]).toBe("first");
  });

  it("forgets aisles that no longer exist", () => {
    expect(names(applyOwnOrder(usual, ["gone", "dairy", "veg", "bakery", "deli", "meat"]))).toEqual(["dairy", "veg", "bakery", "deli", "meat"]);
  });

  it("moves an aisle one place at a time, not past either end", () => {
    const ids = names(usual);
    expect(moveAisleId(ids, "dairy", -1)).toEqual(["veg", "bakery", "deli", "dairy", "meat"]);
    expect(moveAisleId(ids, "veg", -1)).toEqual(ids);
    expect(moveAisleId(ids, "dairy", 1)).toEqual(ids);
  });
});
