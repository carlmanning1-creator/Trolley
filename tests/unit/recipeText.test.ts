import { describe, expect, it } from "vitest";
import { pageText, recipeFromJsonLd, recipeTextFromHtml } from "@/lib/recipeText";

const ld = (data: unknown) => `<html><head><script type="application/ld+json">${JSON.stringify(data)}</script></head><body>x</body></html>`;

describe("recipe pages", () => {
  it("reads the name and ingredient lines from the page's recipe data", () => {
    const html = ld({ "@type": "Recipe", name: "Chicken &amp; leek pie", recipeIngredient: ["800g chicken thighs", "2 <b>leeks</b>"] });
    expect(recipeFromJsonLd(html)).toEqual({ name: "Chicken & leek pie", ingredients: ["800g chicken thighs", "2 leeks"] });
  });

  it("finds a recipe inside a @graph, or with several types", () => {
    const html = ld({ "@context": "https://schema.org", "@graph": [{ "@type": "WebPage" }, { "@type": ["Recipe", "NewsArticle"], name: "Tacos", recipeIngredient: ["Mince"] }] });
    expect(recipeFromJsonLd(html)?.name).toBe("Tacos");
  });

  it("skips broken data and falls back to the page text without scripts or menus", () => {
    const html = `<title>Nan's scones</title><script type="application/ld+json">{oops</script><nav>Home</nav><p>3 cups flour</p><script>track()</script><p>1 cup cream</p>`;
    expect(recipeFromJsonLd(html)).toBeNull();
    const text = recipeTextFromHtml(html);
    expect(text).toContain("Page title: Nan's scones");
    expect(text).toContain("3 cups flour\n");
    expect(text).not.toMatch(/Home|track/);
  });

  it("keeps page text to a sensible size", () => {
    expect(pageText(`<p>${"a ".repeat(50_000)}</p>`).length).toBeLessThanOrEqual(40_000);
  });
});
