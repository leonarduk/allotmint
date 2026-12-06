import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { sendTelegramMessage } from '../../api';
import SectionCard from '../SectionCard';

type SendStatus = 'idle' | 'sending' | 'sent' | 'error';

function useTelegramTest() {
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState<SendStatus>('idle');
  async function send() {
    setStatus('sending');
    try {
      await sendTelegramMessage(message);
      setStatus('sent');
      setMessage('');
    } catch (err) {
      console.error('Failed to send Telegram message', err);
      setStatus('error');
    }
  }
  return { message, setMessage, status, send };
}

function TelegramTest() {
  const { t } = useTranslation();
  const { message, setMessage, status, send } = useTelegramTest();
  const statusText = {
    idle: '',
    sending: t('support.status.sending'),
    sent: t('support.status.sent'),
    error: t('support.status.error'),
  }[status];
  return (
    <SectionCard title={t('support.settings.telegramTest')}>
      <textarea
        aria-label={t('support.settings.telegramLabel')}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        rows={4}
        className="w-full rounded border px-2 py-1"
      />
      <div className="mt-2">
        <button
          type="button"
          onClick={() => void send()}
          disabled={!message}
          className="rounded bg-blue-600 px-4 py-2 text-white disabled:opacity-50"
        >
          {t('support.send')}
        </button>
        <span role="status" className="ml-2">
          {statusText}
        </span>
      </div>
    </SectionCard>
  );
}

export default function NotificationExtras() {
  return <TelegramTest />;
}
