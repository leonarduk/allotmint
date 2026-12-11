import { useTranslation } from 'react-i18next';
import { useConfig } from '../ConfigContext';
import { tabbedPage } from '../lib/tabbedPages';
import type { Mode } from '../modes';

/** The page's h1: the name of the menu entry that leads to this tab. */
export default function TabbedPageHeading({ mode }: { mode: Mode }) {
  const { t } = useTranslation();
  const { tabs, disabledTabs } = useConfig();
  const page = tabbedPage(mode, '', tabs, disabledTabs);
  if (!page) return null;
  return <h1 className="mb-3 text-2xl md:text-4xl">{t(page.menuKey)}</h1>;
}
