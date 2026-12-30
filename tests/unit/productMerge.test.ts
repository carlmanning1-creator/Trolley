import { describe, expect, it } from "vitest";
import { findProductDuplicates, keeperOrder, usageText, type ProductUse } from "@/lib/productMerge";
import type { ProductRow } from "@/lib/types";

const t = (n: number) => `2026-12-0${n}T00:00:00.000Z`;
const product = (id: string, name: string, extra: Partial<ProductRow> = {}): ProductRow => ({
  id,
  household_id: "h",
  name,
  barcode: null,
  aisle_id: null,
  image_path: null,
  image_source: "none",
  off_code: null,
  is_staple: false,
  default_quantity: null,
  default_unit: null,
  times_bought: 0,
  last_bought_at: null,
  deleted_at: null,
  created_at: t(1),
  updated_at: t(1),
  ...extra,
});
const names = (groups: ProductRow[][]) => groups.map((g) => g.map((p) => p.name));

describe("findProductDuplicates", () => {
  const uses = new Map<string, ProductUse>([
    ["m1", { bought: 6, meals: 0 }],
    ["m2", { bought: 5, meals: 0 }],
    ["o1", { bought: 4, meals: 0 }],
    ["o2", { bought: 2, meals: 1 }],
  ]);

  it("groups names that are the same thing, staple first, then most used", () => {
    const all = [
      product("m1", "Mushroom"),
      product("m2", "Mushrooms", { is_staple: true }),
      product("o1", "Orange juice"),
      product("o2", "Orange Juice"),
      product("c1", "Cheese"),
      product("c2", "Cream cheese"),
      product("b1", "Bread"),
    ];
    expect(names(findProductDuplicates(all, uses))).toEqual([
      ["Mushrooms", "Mushroom"],
      ["Orange juice", "Orange Juice"],
    ]);
  });

  it("never suggests products someone said are different, or hidden ones", () => {
    const all = [
      product("y1", "Yogurt", { distinct_from: ["y2"] }),
      product("y2", "Yogurts"),
      product("p1", "Pizza base"),
      product("p2", "Pizza bases", { deleted_at: t(2) }),
    ];
    expect(findProductDuplicates(all, uses)).toEqual([]);
  });

  it("joins three ways of writing the same thing into one group", () => {
    const all = [product("a", "Tomato"), product("b", "Tomatoes", { is_staple: true }), product("c", "Tomatos")];
    expect(names(findProductDuplicates(all, new Map()))).toEqual([["Tomatoes", "Tomato", "Tomatos"]]);
  });
});

describe("keeperOrder and usageText", () => {
  it("falls back to the oldest when nothing else separates them", () => {
    const order = keeperOrder([product("b", "Yogurts", { created_at: t(3) }), product("a", "Yogurt", { created_at: t(2) })], new Map());
    expect(order.map((p) => p.name)).toEqual(["Yogurt", "Yogurts"]);
  });

  it("says how a product is used", () => {
    expect(usageText({ bought: 9, meals: 2 }, true)).toBe("⭐ bought 9× in 2 meals");
    expect(usageText({ bought: 0, meals: 1 }, false)).toBe("in 1 meal");
    expect(usageText(undefined, false)).toBe("not used yet");
  });
});
