import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';

import EmptyState from './EmptyState';
import { InstrumentSearchBar } from './InstrumentSearchBar';

/** Shown for a URL that matches no page, with the URL left as typed (#12200). */
export default function NotFoundPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  return (
    <EmptyState
      role="alert"
      data-testid="not-found-page"
      message={t('app.notFound', {
        defaultValue: "There's no page at {{path}}. It may have moved, or the address may be mistyped.",
        path: pathname,
      })}
      actions={[
        { label: t('app.returnHome', 'Return home'), onClick: () => navigate('/') },
      ]}
    >
      <div className="mt-4 flex justify-center">
        <InstrumentSearchBar />
      </div>
    </EmptyState>
  );
}
