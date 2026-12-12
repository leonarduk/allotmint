import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { useIsAdmin } from '../hooks/useIsAdmin';
import EmptyState from './EmptyState';

// Settings > Pages and features, where each page is switched on or off.
const PAGES_AND_FEATURES_PATH = '/support?view=settings&group=pages';

export default function DisabledFeature() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const isAdmin = useIsAdmin();

  return (
    <EmptyState
      role="status"
      aria-live="polite"
      message={t(
        'app.featureDisabled',
        'This page is switched off for this application.'
      )}
      actions={[
        {
          label: t('app.returnHome', 'Return home'),
          onClick: () => navigate('/'),
        },
        ...(isAdmin
          ? [
              {
                label: t('app.switchOnInSettings', 'Open Pages and features'),
                onClick: () => navigate(PAGES_AND_FEATURES_PATH),
              },
            ]
          : []),
      ]}
    />
  );
}
