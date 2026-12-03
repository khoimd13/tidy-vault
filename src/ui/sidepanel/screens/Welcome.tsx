import { useI18n } from '../../i18n';
import { Brand } from '../components/Brand';
import { LanguagePicker } from '../components/LanguagePicker';

export function Welcome({ onStart }: { onStart: () => void }) {
  const { t } = useI18n();
  return (
    <main class="screen welcome">
      <Brand large />
      <h1 tabIndex={-1}>{t('welcomeTitle')}</h1>
      <p class="muted">{t('welcomeBody')}</p>
      <ul class="promises">
        <li>{t('promiseLocal')}</li>
        <li>{t('promiseSuggest')}</li>
        <li>{t('promiseDecide')}</li>
      </ul>
      <button class="primary" onClick={onStart}>
        {t('getStarted')}
      </button>
      <LanguagePicker />
      <p class="muted legal">{t('notAffiliated')}</p>
    </main>
  );
}
