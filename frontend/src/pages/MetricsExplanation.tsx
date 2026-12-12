import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useSearchParams } from 'react-router-dom';

import { GlossarySurface } from '../components/GlossarySurface';
import { anchorFromHash, glossaryContextParams } from '../lib/glossary';
import { useGlossary } from '../lib/glossaryContext';

interface ContentsItem {
  index: number;
  title: string;
  visible: boolean;
}

/**
 * An entry is a leaf element with an id that carries its own heading: the
 * glossary markup is shared with the modal, so the filter reads the rendered
 * DOM rather than forking that markup.
 */
function leafEntries(section: HTMLElement): HTMLElement[] {
  const withHeading = Array.from(
    section.querySelectorAll<HTMLElement>('div[id]')
  ).filter((el) => el.querySelector('h3') !== null);
  return withHeading.filter(
    (el) => !withHeading.some((other) => other !== el && el.contains(other))
  );
}

/**
 * Hides entries (and sections left empty) that do not match `query`; returns
 * the contents list. An empty query shows everything, so deep links keep
 * working on arrival.
 */
function applyFilter(root: HTMLElement, query: string): ContentsItem[] {
  const needle = query.trim().toLowerCase();
  const sections = Array.from(root.querySelectorAll<HTMLElement>('section'));
  return sections.flatMap((section, index) => {
    const heading = section.querySelector('h2');
    const title = heading?.textContent?.trim() ?? '';
    const entries = leafEntries(section);
    const titleMatches = needle !== '' && title.toLowerCase().includes(needle);
    let anyVisible = false;
    for (const entry of entries) {
      const show =
        needle === '' ||
        titleMatches ||
        (entry.textContent ?? '').toLowerCase().includes(needle);
      entry.style.display = show ? '' : 'none';
      anyVisible ||= show;
    }
    const visible = needle === '' || titleMatches || anyVisible;
    section.style.display = visible ? '' : 'none';
    return title ? [{ index, title, visible }] : [];
  });
}

/**
 * Full-page glossary at /metrics-explained.
 *
 * The in-app glossary opens as a modal over the current page (#11616), so this
 * route now exists as the deep-link fallback: bookmarks, external links and
 * `/metrics-explained#<anchor>` all still resolve to a working glossary.
 */
export default function MetricsExplanation() {
  const [searchParams] = useSearchParams();
  const { hash } = useLocation();
  // An in-page glossary link scrolls this page through the provider: a
  // same-path hash navigation is not a route change the router acts on (#11616).
  const glossary = useGlossary();
  const { owner, group, benchmark, days } = glossaryContextParams(searchParams);

  const backTarget = useMemo(() => {
    if (group) return `/?group=${encodeURIComponent(group)}`;
    if (owner) return `/portfolio/${encodeURIComponent(owner)}`;
    return '/';
  }, [group, owner]);

  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState('');
  const [contents, setContents] = useState<ContentsItem[]>([]);
  const surfaceRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (surfaceRef.current) {
      setContents(applyFilter(surfaceRef.current, query));
    }
  }, [query, i18n.language, glossary?.pageAnchor]);

  // A link to an entry must never land on a filtered-out one: a new anchor
  // clears the filter, unhides everything and re-scrolls to the target.
  const anchor = glossary?.pageAnchor ?? anchorFromHash(hash);
  useEffect(() => {
    const root = surfaceRef.current;
    if (!anchor || !root) return;
    const target = Array.from(root.querySelectorAll<HTMLElement>('[id]')).find(
      (element) => element.id === anchor
    );
    // The surface already scrolls to visible anchors, and a filter the user
    // typed is only discarded when it is what hides the link's target.
    let wasHidden = false;
    for (
      let el: HTMLElement | null = target ?? null;
      el && el !== root;
      el = el.parentElement
    ) {
      if (el.style.display === 'none') wasHidden = true;
    }
    if (!wasHidden) return;
    setQuery('');
    setContents(applyFilter(root, ''));
    target?.scrollIntoView?.({ block: 'start' });
  }, [anchor]);

  const jumpTo = (index: number) => {
    const sections = surfaceRef.current?.querySelectorAll('section');
    sections?.[index]?.scrollIntoView?.({ block: 'start' });
  };

  const visibleContents = contents.filter((item) => item.visible);

  return (
    <main className="container mx-auto max-w-5xl p-4">
      <div className="mb-6 space-y-3">
        <label className="block text-sm font-medium" htmlFor="glossary-filter">
          {t('metricsExplanation.filterLabel', 'Filter glossary')}
        </label>
        <input
          id="glossary-filter"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t(
            'metricsExplanation.filterPlaceholder',
            'Type a term, e.g. Sharpe or pension'
          )}
          className="w-full rounded border border-slate-600 bg-transparent p-2"
        />
        <nav
          aria-label={t(
            'metricsExplanation.contentsLabel',
            'Glossary contents'
          )}
        >
          {visibleContents.length === 0 && query.trim() !== '' ? (
            <p className="text-sm text-gray-400">
              {t('metricsExplanation.noMatches', 'No glossary entries match.')}
            </p>
          ) : (
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {visibleContents.map((item) => (
                <li key={item.index}>
                  <button
                    type="button"
                    className="text-blue-500 hover:underline"
                    onClick={() => jumpTo(item.index)}
                  >
                    {item.title}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </nav>
      </div>
      <div ref={surfaceRef}>
        <GlossarySurface
          owner={owner}
          group={group}
          benchmark={benchmark}
          days={days}
          anchor={anchor}
          backTo={backTarget}
          className="space-y-10"
        />
      </div>
    </main>
  );
}
