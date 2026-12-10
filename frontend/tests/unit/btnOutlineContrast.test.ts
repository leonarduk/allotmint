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

function token(block: string, name: string): string {
  const m = block.match(new RegExp(`${name}:\\s*([^;]+);`));
  if (!m) throw new Error(`missing ${name}`);
  return m[1].trim();
}
// First :root block is dark; the light override is the first media-query block.
const darkRoot = css.slice(css.indexOf(":root"), css.indexOf("@media (prefers-color-scheme: light)"));
const lightRoot = css.slice(css.indexOf("@media (prefers-color-scheme: light)"));
const view = readFileSync(resolve(__dirname, "../../src/pages/SectorPerformance.tsx"), "utf8");

describe("btn-outline (#11692)", () => {
  it("takes its colours from theme tokens, not hard-coded white", () => {
    const rule = css.match(/\.btn-outline\s*\{[^}]*\}/)?.[0] ?? "";
    expect(rule).toContain("var(--surface-card-color)");
    expect(rule).not.toMatch(/#fff|white/i);
  });

  it("light-mode label has >= 4.5:1 contrast on the card background", () => {
    const fg = token(lightRoot, "--surface-card-color");
    const bg = token(lightRoot, "--surface-card-bg");
    expect(ratio(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it("dark-mode label has >= 4.5:1 contrast on the card background", () => {
    const fg = token(darkRoot, "--surface-card-color");
    const bg = token(darkRoot, "--surface-card-bg");
    const [r, g, b] = fg.match(/[\d.]+/g)!.map(Number);
    const hex = "#" + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
    expect(ratio(hex, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it("export buttons on the instrument view use btn-outline", () => {
    expect(view).toMatch(/'rounded btn-outline /);
    for (const aria of ["exportInstrumentsCsvAria", "exportInstrumentsPdfAria"]) {
      const idx = view.indexOf(aria);
      expect(view.slice(idx, idx + 100)).toContain("className={className}");
    }
  });
});
