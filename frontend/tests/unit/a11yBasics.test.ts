import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(resolve(__dirname, '../../src', p), 'utf8');

describe('a11y basics (#11699)', () => {
  it('App renders a skip link targeting the focusable main landmark', () => {
    const app = read('App.tsx');
    expect(app).toContain('href="#main-content"');
    expect(app).toMatch(/<main id="main-content" tabIndex=\{-1\}/);
  });

  it('every column header in HoldingsTable declares a scope', () => {
    const src = read('components/HoldingsTable.tsx');
    const ths = src.match(/<th(\s|>)[^>]*?(>|\n[^>]*>)/g) ?? [];
    expect(ths.length).toBeGreaterThan(10);
    for (const th of ths) expect(th).toContain('scope=');
  });

  it('keyboard focus ring is a solid outline, not a faint shadow', () => {
    expect(read('index.css')).toMatch(/:focus-visible\s*\{\s*outline: 3px solid/);
  });
});
