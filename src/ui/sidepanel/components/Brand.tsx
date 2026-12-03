import { useI18n } from '../../i18n';
import { assetUrl } from '../../lib/clipClient';

/** Logo and "Vault Tidy for Google Photos", so it is clear at a glance what this works with. */
export function Brand({ large = false }: { large?: boolean }) {
  const { t } = useI18n();
  return (
    <div class={large ? 'brand large' : 'brand'}>
      <img src={assetUrl('icons/icon-128.png')} alt="" />
      <span>
        <strong>Vault Tidy</strong> <span class="muted">{t('forPhotos')}</span>
      </span>
    </div>
  );
}
