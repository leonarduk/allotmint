import { useTranslation } from 'react-i18next';
import { saveMenuView, useMenuView } from '../lib/menuView';

/** The menu's "Advanced" switch: planner pages only, or every page (#12077). */
export default function AdvancedMenuSwitch() {
  const { t } = useTranslation();
  const advanced = useMenuView() === 'advanced';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={advanced}
      title={t('app.advancedMenuHint')}
      onClick={() => saveMenuView(advanced ? 'simple' : 'advanced')}
      className="flex min-h-11 w-full items-center gap-2 rounded bg-transparent px-3 py-2 text-sm font-medium text-[var(--menu-text)] transition-colors duration-150 hover:bg-[var(--menu-hover-bg)] hover:text-[var(--menu-text-active)] focus:outline-none focus-visible:ring sm:w-auto"
    >
      {/* Off: drawn in the menu's text colour, so it reads in both themes. On:
          a blue accent with a pale knob, the same in both. */}
      <span
        aria-hidden="true"
        className={`relative inline-block h-4 w-7 shrink-0 rounded-full border transition-colors duration-150 ${
          advanced ? 'border-blue-600 bg-blue-600' : 'border-[var(--menu-text)]'
        }`}
      >
        <span
          className={`absolute top-0.5 h-2.5 w-2.5 rounded-full transition-all duration-150 ${
            advanced ? 'left-3.5 bg-blue-50' : 'left-0.5 bg-[var(--menu-text)]'
          }`}
        />
      </span>
      {t('app.advancedMenu')}
    </button>
  );
}
