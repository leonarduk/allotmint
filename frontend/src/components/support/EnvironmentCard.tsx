import { useTranslation } from 'react-i18next';
import SectionCard from '../SectionCard';

function EnvironmentValue({ name, value }: { name: string; value: string }) {
  const { t } = useTranslation();
  if (name !== 'VITE_API_URL') return <>{value}</>;
  const base = value.replace(/\/$/, '');
  return (
    <>
      <a href={value}>{value}</a>{' '}
      <a href={`${base}/api-console`}>
        {t('support.apiConsole', 'API Console')}
      </a>
    </>
  );
}

/** Build info: the Vite variables baked into this frontend build. */
export default function EnvironmentCard() {
  const { t } = useTranslation();
  const entries = Object.entries(import.meta.env).sort();
  return (
    <SectionCard title={t('support.buildInfo')} items={entries}>
      <table className="w-full table-fixed text-sm">
        <tbody>
          {entries.map(([name, value]) => (
            <tr key={name} className="odd:bg-black/10">
              <td className="break-all pr-2 font-medium">{name}</td>
              <td className="break-all">
                <EnvironmentValue name={name} value={String(value)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </SectionCard>
  );
}
