import sharp from "sharp";

// A recipe card, photographed slightly crooked: name, ingredients with amounts, and a method
// the reader should ignore.
const LINES: [string, number, boolean][] = [
  ["Chicken and leek pie", 34, true],
  ["Serves 4", 20, false],
  ["", 16, false],
  ["Ingredients", 24, true],
  ["800g chicken thighs, cut into chunks", 20, false],
  ["2 leeks, thinly sliced", 20, false],
  ["2 sheets puff pastry", 20, false],
  ["300ml thickened cream", 20, false],
  ["1 cup chicken stock", 20, false],
  ["2 tbsp plain flour", 20, false],
  ["30g butter", 20, false],
  ["Salt and pepper, to taste", 20, false],
  ["", 16, false],
  ["Method", 24, true],
  ["1. Melt the butter and cook the leeks until soft.", 18, false],
  ["2. Add the chicken, then the flour, stock and cream.", 18, false],
  ["3. Top with pastry and bake at 200C for 30 minutes.", 18, false],
];

export async function recipePhoto(): Promise<Buffer> {
  let y = 50;
  const text = LINES.map(([l, size, bold]) => {
    y += size + 14;
    return `<text x="40" y="${y}" font-family="DejaVu Serif, serif" font-size="${size}" font-weight="${bold ? 700 : 400}" fill="#2b2b2b">${l
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")}</text>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="${y + 60}">
    <rect width="100%" height="100%" fill="#fbf7ee"/>${text}</svg>`;
  return sharp(Buffer.from(svg))
    .rotate(-1.5, { background: "#7a6f62" })
    .extend({ top: 30, bottom: 30, left: 30, right: 30, background: "#7a6f62" })
    .jpeg({ quality: 88 })
    .toBuffer();
}
