import { useEffect, useState } from 'preact/hooks';
import { useI18n } from '../../i18n';
import { getFlag, setFlag } from '../../lib/chromeApi';

/** A small first-time hint. Once dismissed it never comes back. */
export function Tip({ id, text }: { id: string; text: string }) {
  const { t } = useI18n();
  const key = `tip-${id}`;
  // Hidden until we know it wasn't dismissed before, so it never flashes.
  const [show, setShow] = useState(false);
  useEffect(() => {
    void getFlag(key).then((seen) => setShow(!seen));
  }, [key]);
  if (!show) return null;
  return (
    <aside class="tip">
      <span>{text}</span>
      <button
        class="link"
        onClick={() => {
          setShow(false);
          void setFlag(key, true);
        }}
      >
        {t('gotIt')}
      </button>
    </aside>
  );
}
