import { useEffect } from 'react';
import { Bell } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export function TodoReminderLip({ idle, pending, sitePending, open }: { idle: boolean; pending: boolean; sitePending?: boolean; open: () => void }) {
  const { t } = useTranslation();
  const title = t(sitePending ? 'wiSite.manualAlert' : 'notchDeadline.advance');
  useEffect(() => {
    window.api?.setTodoReminderLip?.(pending);
  }, [pending]);
  useEffect(() => () => window.api?.setTodoReminderLip?.(false), []);

  return idle && pending ? (
    <button type="button" className="notch-todo-lip" data-site-verification-lip={sitePending || undefined}
      aria-label={title} title={title} onClick={event => {
      event.stopPropagation();
      open();
    }}>
      <Bell size={12} aria-hidden="true" />
      {sitePending && <span>{t('wiSite.manualShort')}</span>}
    </button>
  ) : null;
}
