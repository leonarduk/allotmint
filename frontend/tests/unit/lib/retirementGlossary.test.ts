import { describe, expect, it } from 'vitest';
import de from '../../../src/locales/de/translation.json';
import en from '../../../src/locales/en/translation.json';
import es from '../../../src/locales/es/translation.json';
import fr from '../../../src/locales/fr/translation.json';
import itLocale from '../../../src/locales/it/translation.json';
import pt from '../../../src/locales/pt/translation.json';
import {
  RETIREMENT_GLOSSARY,
  RETIREMENT_GLOSSARY_ANCHOR,
} from '@/lib/retirementGlossary';

type Tree = { [key: string]: string | Tree };
const strings = (((en as unknown as Tree).metricsExplanation as Tree)
  .sections as Tree).retirement as Tree;

describe('Retirement glossary (#11890)', () => {
  it('has unique anchors and keys, none clashing with the section anchor', () => {
    const ids = RETIREMENT_GLOSSARY.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain(RETIREMENT_GLOSSARY_ANCHOR);
    const keys = RETIREMENT_GLOSSARY.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('keeps each English default in step with the en locale', () => {
    for (const entry of RETIREMENT_GLOSSARY) {
      const s = strings[entry.key] as Tree;
      expect(s?.title, entry.key).toBe(entry.title);
      expect(s?.detail, entry.key).toBe(entry.detail);
    }
  });

  it('defines the terms the Pension Forecast uses', () => {
    const titles = RETIREMENT_GLOSSARY.map((e) => e.title.toLowerCase()).join('|');
    for (const term of [
      "today's money",
      'annual allowance',
      'lump sum allowance',
      'tax-free cash',
      'drawdown order',
      'sequence-of-returns',
      'state pension age',
      'runway',
    ]) {
      expect(titles).toContain(term);
    }
  });

  it('describes Runway as the page computes it, with no shortfall verdict (#12009)', () => {
    const runway = RETIREMENT_GLOSSARY.find((e) => e.id === 'runway');
    expect(runway?.detail).toContain('no growth, tax or income');
    expect(runway?.detail).toContain('not a projection');
    expect(runway?.detail).not.toMatch(/shortfall/i);
  });

  it('states Runway in months of current spending, as the Forecast does (#12051)', () => {
    const runway = RETIREMENT_GLOSSARY.find((e) => e.id === 'runway');
    expect(runway?.detail).toContain('current monthly spending');
    expect(runway?.detail).toContain('shown in months');
    for (const locale of [en, de, es, fr, itLocale, pt]) {
      const { intro } = locale.metricsExplanation.sections.retirement;
      expect(intro).toContain(en.app.modes.taxAndCash);
    }
  });

  it.each(Object.entries({ de, es, fr, it: itLocale, pt }))(
    'translates Runway under the name the Pension Forecast uses (%s)',
    (_lang, locale) => {
      const { runway } = locale.metricsExplanation.sections.retirement;
      expect(runway.title).toBe(locale.pensionForecast.snapshot.runwayHeading);
      expect(runway.detail).not.toBe((strings.runway as Tree).detail);
    }
  );
});
