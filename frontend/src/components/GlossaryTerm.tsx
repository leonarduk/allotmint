import { useTranslation } from 'react-i18next';
import { RETIREMENT_GLOSSARY } from '../lib/retirementGlossary';
import InfoTip from './InfoTip';

interface GlossaryTermProps {
  /** Anchor of an entry in RETIREMENT_GLOSSARY. */
  id: string;
  /** Show the term's name too, where the text beside the tip does not say it. */
  named?: boolean;
}

/**
 * Opens a retirement term's glossary definition where the term is used (#12132).
 * The text is the glossary's own locale entry, so the two cannot drift apart.
 */
export default function GlossaryTerm({ id, named }: GlossaryTermProps) {
  const { t } = useTranslation();
  const entry = RETIREMENT_GLOSSARY.find((candidate) => candidate.id === id);
  if (!entry) return null;
  const base = `metricsExplanation.sections.retirement.${entry.key}`;
  const term = t(`${base}.title`, entry.title);
  return (
    <span className="whitespace-nowrap print:hidden">
      {named && term}
      <InfoTip
        label={t('common.termHelp', { term })}
        to={`/metrics-explained#${entry.id}`}
      >
        {t(`${base}.detail`, entry.detail)}
      </InfoTip>
    </span>
  );
}
