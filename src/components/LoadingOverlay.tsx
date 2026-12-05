import { useEffect, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { UI } from '../../config/ui';
import { BACK_PRIORITY } from '../backNavigation';
import { useBackDismiss } from '../useBackDismiss';
import { useText } from '../i18n/useText';
import './LoadingOverlay.css';

export default function LoadingOverlay({ visible }: { visible: boolean }) {
  const { t } = useText();
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);
  useBackDismiss(null, BACK_PRIORITY.LOADING_OVERLAY, visible || mounted);

  useEffect(() => {
    if (visible) return;
    const timer = setTimeout(() => setMounted(false), UI.LOADING_FADE_MS);
    return () => clearTimeout(timer);
  }, [visible]);
  if (!visible && !mounted) return null;
  return createPortal(
    <div
      className={`loading-overlay${visible ? '' : ' loading-overlay--fading'}`}
      style={{ '--loading-fade-ms': `${UI.LOADING_FADE_MS}ms` } as CSSProperties}
      role="status"
      aria-live="polite"
    >
      <div className="loading-text">{t('app.loading')}</div>
    </div>,
    document.body,
  );
}
