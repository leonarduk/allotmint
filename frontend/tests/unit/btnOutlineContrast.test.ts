import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "../../src/index.css"), "utf8");

function lum(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("btn-outline (#11692)", () => {
  it("takes its colours from theme tokens, not hard-coded white", () => {
    const rule = css.match(/\.btn-outline\s*\{[^}]*\}/)?.[0] ?? "";
    expect(rule).toContain("var(--surface-card-color)");
    expect(rule).not.toMatch(/#fff|white/i);
  });

  it("light-mode label colour has >= 4.5:1 contrast on the light page/card", () => {
    // light tokens: --surface-card-color #213547 on --surface-card-bg #f5f5f5
    expect(css).toContain("--surface-card-color: #213547");
    expect(ratio("#213547", "#f5f5f5")).toBeGreaterThanOrEqual(4.5);
  });
});
