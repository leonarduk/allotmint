import { useTranslation } from 'react-i18next';

/** A link to where a figure was read, with the day it was read. */
export function SourceLink({ url, asOf }: { url: string; asOf: string }) {
  const { t } = useTranslation();
  return (
    <>
      <a
        href={url}
        target="_blank"
        rel="noreferrer noopener"
        className="underline"
      >
        {t('cashDrag.source')}
      </a>{' '}
      ({t('cashDrag.asOf', { date: asOf })})
    </>
  );
}
