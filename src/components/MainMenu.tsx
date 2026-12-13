/**
 * MainMenu component for Volcanae.
 * Pre-game screen with Continue / New Game / Load Game / Options panels.
 * Plays a dedicated menu music track.
 */

import { useEffect, useRef, useState, useCallback, useMemo, type CSSProperties } from 'react';
import { useMenuStore } from '../menuStore';
import { selectHasUnseen, useChangelogStore } from '../changelogStore';
import { groupChangelogByDay, isNewerThan, type PlayerChangelogCategory, type PlayerChangelogDay } from '../changelog/playerChangelog';
import { useBackDismiss } from '../useBackDismiss';
import { BACK_PRIORITY } from '../backNavigation';
import { useGameStore } from '../gameStore';
import { useSoundOptionsStore } from '../soundOptionsStore';
import { useHintOptionsStore } from '../hintOptionsStore';
import { useGraphicsOptionsStore, useReducedMotion } from '../graphicsOptionsStore';
import { useDevOptionsStore } from '../devOptionsStore';
import {
  listSlots,
  slotCount,
  deleteSlot,
  exportSlot,
  importSlotFromFile,
  migrateLegacyIfPresent,
  requestPersist,
  isPersisted,
  estimateUsage,
  idbAvailable,
  isSlotCompatible,
  getNextDefaultSlotName,
} from '../saveSystem';
import type { SaveSlotMeta } from '../saveSystem';
import { SAVE } from '../gameConfig';
import { Difficulty, GraphicsQuality, GridLineMode } from '../types';
import { useTerrainRenderStore } from '../terrain/terrainRenderStore';
import { useText } from '../i18n/useText';
import type { TextKey } from '../i18n/i18n';
import { useLocaleStore } from '../i18n/localeStore';
import { LOCALE_ENDONYMS, RELEASE_LOCALES } from '../../config/i18n';
import { MENU_TRACK } from '../musicSystem';
import { FitText } from './FitText';
import { AttentionBadge } from './AttentionBadge';
import './MainMenu.css';

// ============================================================================
// DIFFICULTY LABELS & DESCRIPTIONS
// ============================================================================

function getBaseAssetUrl(path: string): string {
  const base = import.meta.env.BASE_URL.endsWith('/') ? import.meta.env.BASE_URL : `${import.meta.env.BASE_URL}/`;
  return `${base}${path.replace(/^\/+/, '')}`;
}

// ============================================================================
// SVG ICONS
// All 24×24 viewBox, stroke-based (except play which is fill).
// Use currentColor so CSS controls the tint.
// ============================================================================

function IconPlay() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M8 5.5v13l11-6.5-11-6.5Z" fill="currentColor" />
    </svg>
  );
}

function IconChevronRight({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M9 6l6 6-6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconChevronLeft({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M15 6l-6 6 6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconNew() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M14.5 3.5l6 6M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1Z"
        stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconFolder() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 8a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8Z"
        stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
    </svg>
  );
}

function IconGear() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" stroke="currentColor" strokeWidth="1.7" />
      <path d="M19.4 13.5a1.7 1.7 0 0 0 .35 1.9l.05.05a2 2 0 1 1-2.83 2.83l-.05-.05a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-2.9-1.2l-.05.05A2 2 0 1 1 4.19 16.9l.05-.05a1.7 1.7 0 0 0-1.2-2.9H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.2-2.9l-.05-.05A2 2 0 1 1 7.1 4.19l.05.05a1.7 1.7 0 0 0 1.9.35H9a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.9-.35l.05-.05a2 2 0 1 1 2.83 2.83l-.05.05a1.7 1.7 0 0 0-.35 1.9V9a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1.5Z"
        stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconGlobe() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.6" />
      <path d="M3 12h18M12 3c2.5 2.6 2.5 15.4 0 18M12 3c-2.5 2.6-2.5 15.4 0 18"
        stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

function IconVolcano() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 20l6-15 3 7 2-3 5 11H4Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}

function IconSparkle({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M14.5 4l1 6 4-2-2 5 3 2-5 1 1 4-4-3-4 3 1-4-5-1 3-2-2-5 4 2 1-6 3 0Z"
        stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  );
}

function IconScroll() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
      <path d="M8 4h9a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H9" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M8 4a2 2 0 0 0-2 2v2h4V6a2 2 0 0 0-2-2Z" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M10 7v11a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-1h4" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M13 9h3M13 12h3M13 15h2" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function IconArrows() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
      <path d="M5 8h13l-3.5-3.5M19 16H6l3.5 3.5" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconWrench() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
      <path d="M14.7 6.3a4 4 0 0 0-5.2 5.2L4.5 16.5a1.8 1.8 0 0 0 2.5 2.5l5-5a4 4 0 0 0 5.2-5.2l-2.4 2.4-2.3-.4-.4-2.3 2.6-2.2Z" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}

function IconXCircle() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.6" />
      <path d="M6 6l12 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function IconExport() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 4v11m0 0l-4-4m4 4l4-4M5 19h14" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconImport() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 20V9m0 0l-4 4m4-4l4 4M5 5h14" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconTrash() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M5 7h14M9 7V5h6v2m-8 0l1 12h8l1-12" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconClose() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

// ============================================================================
// MENU MUSIC HOOK
// ============================================================================

const MENU_MUSIC_BREAK_MS = 10_000;

function useMenuMusic(): void {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const screen = useMenuStore((s) => s.screen);
  const volume = useSoundOptionsStore((s) => s.volume);
  const muted = useSoundOptionsStore((s) => s.muted);
  const pendingRef = useRef<(() => void) | null>(null);
  const breakTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Create the audio element once.
  useEffect(() => {
    const audio = new Audio();
    audioRef.current = audio;

    return () => {
      audio.pause();
      audio.src = '';
      audioRef.current = null;
    };
  }, []);

  // Sync volume/muted.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = muted ? 0 : volume;
  }, [volume, muted]);

  // Start/stop based on screen.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    function clearBreakTimer() {
      if (breakTimerRef.current !== null) {
        clearTimeout(breakTimerRef.current);
        breakTimerRef.current = null;
      }
    }

    function clearPending() {
      if (pendingRef.current) {
        window.removeEventListener('pointerdown', pendingRef.current);
        window.removeEventListener('keydown', pendingRef.current);
        pendingRef.current = null;
      }
    }

    function playTrack(el: HTMLAudioElement) {
      el.currentTime = 0;
      el.play().catch(() => {
        // Autoplay blocked — wait for user interaction.
        const resume = () => {
          pendingRef.current = null;
          window.removeEventListener('pointerdown', resume);
          window.removeEventListener('keydown', resume);
          el.play().catch(() => undefined);
        };
        pendingRef.current = resume;
        window.addEventListener('pointerdown', resume);
        window.addEventListener('keydown', resume);
      });
    }

    if (screen !== 'MENU') {
      audio.pause();
      audio.src = '';
      clearBreakTimer();
      clearPending();
      return;
    }

    // After each play-through, wait 10 s then replay.
    const handleEnded = () => {
      clearBreakTimer();
      breakTimerRef.current = setTimeout(() => {
        breakTimerRef.current = null;
        playTrack(audio);
      }, MENU_MUSIC_BREAK_MS);
    };
    audio.addEventListener('ended', handleEnded);

    audio.src = `${import.meta.env.BASE_URL}music/${encodeURIComponent(MENU_TRACK)}`;
    audio.volume = muted ? 0 : volume;
    audio.load();
    playTrack(audio);

    return () => {
      audio.removeEventListener('ended', handleEnded);
      clearBreakTimer();
      clearPending();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- volume/muted are applied via audio.volume inline; we intentionally re-run only when screen changes to start/stop the track
  }, [screen]);
}

// ============================================================================
// ROOT PANEL
// ============================================================================

function RootPanel({ hasSave, newestSlot }: { hasSave: boolean; newestSlot: SaveSlotMeta | null }) {
  const { formatNumber, t, toLocaleUpper } = useText();
  const hasUnseen = useChangelogStore(selectHasUnseen);
  const goPanel = useMenuStore((s) => s.goPanel);
  const continueGame = useGameStore((s) => s.continueGame);
  const logoSrc = getBaseAssetUrl('assets/game_logo_transparent_1024px.png');

  const continueSubtitle = newestSlot
    ? toLocaleUpper(t('menu.root.continueSubtitle', {
      turn: formatNumber(newestSlot.turn),
      name: newestSlot.name,
    }))
    : toLocaleUpper(t('menu.root.resumeGame'));

  return (
    <>
      <div className="mm-logo-wrap">
        <img
          className="mm-logo"
          src={logoSrc}
          alt={t('menu.root.logoAlt')}
        />
      </div>

      <div className="mm-rail">
        {hasSave && (
          <button className="mm-btn-continue" onClick={() => continueGame()}>
            <span className="mm-icon-tile-primary">
              <IconPlay />
            </span>
            <span className="mm-continue-labels">
              <span className="mm-continue-title">{t('menu.root.continue')}</span>
              <span className="mm-continue-subtitle">{continueSubtitle}</span>
            </span>
            <span className="mm-chevron-continue">
              <IconChevronRight size={18} />
            </span>
          </button>
        )}

        <button className="mm-btn-secondary" onClick={() => goPanel('NEW', 'forward')}>
          <span className="mm-icon-tile-secondary">
            <IconNew />
          </span>
          <FitText className="mm-btn-secondary-label" text={t('menu.root.newGame')} />
          <span className="mm-chevron-secondary">
            <IconChevronRight size={17} />
          </span>
        </button>

        <button className="mm-btn-secondary" onClick={() => goPanel('LOAD', 'forward')}>
          <span className="mm-icon-tile-secondary">
            <IconFolder />
          </span>
          <FitText className="mm-btn-secondary-label" text={t('menu.root.loadGame')} />
          <span className="mm-chevron-secondary">
            <IconChevronRight size={17} />
          </span>
        </button>

        <button className="mm-btn-secondary" onClick={() => goPanel('OPTIONS', 'forward')}>
          <span className="mm-icon-tile-secondary">
            <IconGear />
          </span>
          <FitText className="mm-btn-secondary-label" text={t('menu.root.options')} />
          <span className="mm-chevron-secondary">
            <IconChevronRight size={17} />
          </span>
        </button>

        <button className="mm-btn-secondary" onClick={() => goPanel('CHANGELOG', 'forward')}>
          <span className="mm-icon-tile-secondary">
            <IconScroll />
            {hasUnseen && <AttentionBadge label={t('menu.changelog.unseen')} />}
          </span>
          <FitText className="mm-btn-secondary-label" text={t('menu.root.changelog')} />
          <span className="mm-chevron-secondary"><IconChevronRight size={17} /></span>
        </button>

        <div className="mm-version">v{__APP_VERSION__}</div>
      </div>
    </>
  );
}

// ============================================================================
// NEW GAME PANEL
// ============================================================================

function HintsControls({ showReset = false }: { showReset?: boolean }) {
  const { t } = useText();
  const hintsEnabled = useHintOptionsStore((s) => s.hintsEnabled);
  const setHintsEnabled = useHintOptionsStore((s) => s.setHintsEnabled);
  const resetShowCounts = useHintOptionsStore((s) => s.resetShowCounts);
  const [showResetConfirmation, setShowResetConfirmation] = useState(false);
  const resetTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimeoutRef.current !== null) {
        window.clearTimeout(resetTimeoutRef.current);
      }
    };
  }, []);

  const handleResetHints = useCallback(() => {
    resetShowCounts();
    setShowResetConfirmation(true);
    if (resetTimeoutRef.current !== null) {
      window.clearTimeout(resetTimeoutRef.current);
    }
    resetTimeoutRef.current = window.setTimeout(() => {
      resetTimeoutRef.current = null;
      setShowResetConfirmation(false);
    }, 1500);
  }, [resetShowCounts]);

  return (
    <>
      <div className="mm-hints-row">
        <span className="mm-hints-label">💡 {t('menu.new.showHints')}</span>
        <button
          className={`mm-hints-toggle${hintsEnabled ? ' mm-hints-toggle--on' : ''}`}
          onClick={() => setHintsEnabled(!hintsEnabled)}
          aria-pressed={hintsEnabled}
          aria-label={hintsEnabled ? t('menu.new.disableHints') : t('menu.new.enableHints')}
        >
          {hintsEnabled ? t('common.on') : t('common.off')}
        </button>
      </div>
      {showReset && (
        <div className="mm-hints-row">
          <span className="mm-hints-label">🔄 {t('menu.new.resetHintCounters')}</span>
          <button
            className="mm-hints-reset"
            onClick={handleResetHints}
            aria-label={t('menu.new.resetHintCounters')}
          >
            {showResetConfirmation ? t('common.done') : t('common.reset')}
          </button>
        </div>
      )}
    </>
  );
}

function NewPanel() {
  const { difficultyLabel, t } = useText();
  const goPanel = useMenuStore((s) => s.goPanel);
  const newGameInSlot = useGameStore((s) => s.newGameInSlot);
  const [selectedDifficulty, setSelectedDifficulty] = useState<Difficulty>(Difficulty.STANDARD);
  const [name, setName] = useState('');
  const [defaultName, setDefaultName] = useState('');
  const [capReached, setCapReached] = useState(false);
  const [starting, setStarting] = useState(false);
  const navDir = useMenuStore((s) => s.navDir);
  const difficultyDescription = selectedDifficulty === Difficulty.EASY
    ? t('menu.new.difficultyEasyDesc')
    : selectedDifficulty === Difficulty.STANDARD
    ? t('menu.new.difficultyStandardDesc')
    : t('menu.new.difficultyHardDesc');

  // Compute default name on mount.
  useEffect(() => {
    async function computeDefault() {
      const slots = await listSlots();
      const d = getNextDefaultSlotName(slots);
      setDefaultName(d);
      setName(d);
    }
    computeDefault();
  }, []);

  // Check slot cap.
  useEffect(() => {
    slotCount().then((count) => setCapReached(count >= SAVE.SLOT_CAP));
  }, []);

  const handleStart = useCallback(async () => {
    if (starting) return;
    const count = await slotCount();
    if (count >= SAVE.SLOT_CAP) {
      setCapReached(true);
      return;
    }
    const finalName = (name.trim() || defaultName).slice(0, SAVE.NAME_MAX_LENGTH);
    setStarting(true);
    await newGameInSlot(finalName, selectedDifficulty);
    // Best-effort persistent storage after first game start (gesture-bound).
    requestPersist().catch(() => undefined);
  }, [starting, name, defaultName, selectedDifficulty, newGameInSlot]);

  return (
    <div className="mm-panel" data-dir={navDir}>
      <div className="mm-panel-inner">
        <div className="mm-panel-header">
          <button className="mm-back-btn" onClick={() => goPanel('ROOT', 'back')} aria-label={t('common.back')}>
            <IconChevronLeft size={20} />
          </button>
          <span className="mm-panel-title">{t('menu.new.title')}</span>
        </div>

        <div className="mm-panel-scroll">
          <div>
            <div className="mm-field-label">{t('menu.new.campaignName')}</div>
            <input
              className="mm-name-input"
              type="text"
              value={name}
              maxLength={SAVE.NAME_MAX_LENGTH}
              placeholder={defaultName}
              onFocus={(e) => e.target.select()}
              onBlur={() => { if (!name.trim()) setName(defaultName); }}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div>
            <div className="mm-field-label">{t('menu.new.difficulty')}</div>
            <div className="mm-difficulty-segs">
              {([Difficulty.EASY, Difficulty.STANDARD, Difficulty.HARD] as Difficulty[]).map((d) => (
                <button
                  key={d}
                  className={`mm-seg-btn${selectedDifficulty === d ? ' mm-seg-btn--active' : ''}`}
                  onClick={() => setSelectedDifficulty(d)}
                >
                  {difficultyLabel(d)}
                </button>
              ))}
            </div>
            <div className="mm-diff-card">
              <div className="mm-diff-card-name">{difficultyLabel(selectedDifficulty)}</div>
              <div className="mm-diff-card-desc">{difficultyDescription}</div>
            </div>
          </div>

          <HintsControls />

          <button className="mm-world-gen-stub" disabled>
            <IconGlobe />
            {t('menu.new.worldGeneration')}
          </button>

          {capReached && (
            <div className="mm-cap-notice">
              {t('menu.new.saveLimit', { slotCap: SAVE.SLOT_CAP })}
              <br />
              <button className="mm-cap-notice-go" onClick={() => goPanel('LOAD', 'forward')}>
                <IconFolder /> {t('menu.new.goToLoadDelete')}
              </button>
            </div>
          )}
        </div>

        <button
          className="mm-btn-cta"
          onClick={handleStart}
          disabled={capReached || starting || !idbAvailable()}
        >
          <IconPlay />
          {starting ? t('menu.new.starting') : t('menu.new.start')}
        </button>
      </div>
    </div>
  );
}

// ============================================================================
// LOAD PANEL
// ============================================================================

function LoadPanel() {
  const { difficultyLabel, formatNumber, formatRelativeTime, t, toLocaleUpper } = useText();
  const goPanel = useMenuStore((s) => s.goPanel);
  const loadIntoGame = useGameStore((s) => s.loadIntoGame);
  const navDir = useMenuStore((s) => s.navDir);
  const [slots, setSlots] = useState<SaveSlotMeta[]>([]);
  const [page, setPage] = useState(0);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    const all = await listSlots();
    setSlots(all);
    setLoading(false);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => { refresh(); }, 0);
    return () => clearTimeout(t);
  }, [refresh]);

  const totalPages = Math.ceil(slots.length / SAVE.SLOTS_PER_PAGE);
  const pageSlots = slots.slice(page * SAVE.SLOTS_PER_PAGE, (page + 1) * SAVE.SLOTS_PER_PAGE);
  const showPagination = slots.length > SAVE.SLOTS_PER_PAGE;

  const handleDelete = useCallback(async (id: string) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }
    await deleteSlot(id);
    setConfirmDeleteId(null);
    setPage(0);
    refresh();
  }, [confirmDeleteId, refresh]);

  const handleExport = useCallback(async (meta: SaveSlotMeta) => {
    const blob = await exportSlot(meta.id);
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${meta.name}${SAVE.EXPORT_FILE_EXT}`;
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  const handleImport = useCallback(async (file: File) => {
    setImportError(null);
    const newMeta = await importSlotFromFile(file);
    if (!newMeta) {
      setImportError(t('menu.load.importError'));
      return;
    }
    setPage(0);
    refresh();
  }, [refresh, t]);

  return (
    <div className="mm-panel" data-dir={navDir}>
      <div className="mm-panel-inner">
        <div className="mm-panel-header">
          <button className="mm-back-btn" onClick={() => goPanel('ROOT', 'back')} aria-label={t('common.back')}>
            <IconChevronLeft size={20} />
          </button>
          <span className="mm-panel-title">{t('menu.load.title')}</span>
        </div>

        {!idbAvailable() && (
          <div className="mm-cap-notice" style={{ marginBottom: '12px' }}>
            {t('menu.load.storageUnavailable')}
          </div>
        )}

        <div className="mm-load-scroll">
          {loading ? (
            <div className="mm-load-empty">{t('menu.load.loading')}</div>
          ) : slots.length === 0 ? (
            <div className="mm-load-empty">{t('menu.load.empty')}</div>
          ) : (
            pageSlots.map((meta, idx) => {
              const compatible = isSlotCompatible(meta);
              const isFirst = page === 0 && idx === 0;
              const rowVariant = !compatible ? 'incompatible' : isFirst ? 'active' : 'normal';
              const iconColorClass = `mm-slot-icon--${rowVariant}`;
              const metaColorClass = `mm-slot-meta--${rowVariant}`;
              const metaLine = toLocaleUpper(t('menu.load.slotMeta', {
                turn: formatNumber(meta.turn),
                difficulty: difficultyLabel(meta.difficulty),
                time: formatRelativeTime(meta.savedAt),
              }));

              return (
                <div key={meta.id} className={`mm-slot-row mm-slot-row--${rowVariant}`}>
                  <div className={`mm-slot-icon ${iconColorClass}`}>
                    {!compatible ? <IconXCircle /> : isFirst ? <IconVolcano /> : <IconSparkle />}
                  </div>
                  <div className="mm-slot-info">
                    <div className="mm-slot-name">{meta.name}</div>
                    <div className={`mm-slot-meta ${metaColorClass}`}>
                      {!compatible ? toLocaleUpper(t('menu.load.incompatible', { version: meta.version })) : metaLine}
                    </div>
                  </div>
                  <div className="mm-slot-actions">
                    <button
                      className={`mm-load-pill ${!compatible ? 'mm-load-pill--disabled' : isFirst ? 'mm-load-pill--active' : 'mm-load-pill--normal'}`}
                      disabled={!compatible}
                      onClick={() => loadIntoGame(meta.id)}
                    >
                      <FitText text={t('menu.load.load')} />
                    </button>
                    <button
                      className="mm-action-btn mm-action-btn--export"
                      title={t('menu.load.export')}
                      onClick={() => handleExport(meta)}
                    >
                      <IconExport />
                    </button>
                    <button
                      className={confirmDeleteId === meta.id ? 'mm-action-btn mm-action-btn--delete-confirm' : 'mm-action-btn mm-action-btn--delete'}
                      title={t('menu.load.delete')}
                      onClick={() => handleDelete(meta.id)}
                    >
                      {confirmDeleteId === meta.id ? t('menu.load.sure') : <IconTrash />}
                    </button>
                    {confirmDeleteId === meta.id && (
                      <button
                        className="mm-action-btn mm-action-btn--export"
                        title={t('menu.load.cancelDelete')}
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        <IconClose />
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {importError && (
          <div className="mm-import-error">{importError}</div>
        )}

        <div className="mm-load-footer">
          <button className="mm-import-pill" onClick={() => fileInputRef.current?.click()}>
            <IconImport /> {t('menu.load.import')}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.volcanae.json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleImport(file);
              e.target.value = '';
            }}
          />
          {showPagination && (
            <div className="mm-pager">
              <button className="mm-pager-btn" disabled={page === 0} onClick={() => setPage((p) => p - 1)} aria-label={t('menu.load.previousPage')}>
                <IconChevronLeft size={15} />
              </button>
              {t('menu.load.page', { page: formatNumber(page + 1), totalPages: formatNumber(totalPages) })}
              <button className="mm-pager-btn" disabled={page >= totalPages - 1} onClick={() => setPage((p) => p + 1)} aria-label={t('menu.load.nextPage')}>
                <IconChevronRight size={15} />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// OPTIONS PANEL
// ============================================================================

function OptionsPanel({
  canInstall,
  isInstalled,
  promptInstall,
}: {
  canInstall: boolean;
  isInstalled: boolean;
  promptInstall: () => void;
}) {
  const { formatKilobytes, t } = useText();
  const locale = useLocaleStore((state) => state.locale);
  const goPanel = useMenuStore((s) => s.goPanel);
  const navDir = useMenuStore((s) => s.navDir);
  const volume = useSoundOptionsStore((s) => s.volume);
  const muted = useSoundOptionsStore((s) => s.muted);
  const setVolume = useSoundOptionsStore((s) => s.setVolume);
  const setMuted = useSoundOptionsStore((s) => s.setMuted);
  const reduceMotion = useReducedMotion();
  const setReduceMotion = useGraphicsOptionsStore((s) => s.setReduceMotion);
  const gridLines = useGraphicsOptionsStore((s) => s.gridLines);
  const setGridLines = useGraphicsOptionsStore((s) => s.setGridLines);
  const quality = useGraphicsOptionsStore((s) => s.quality);
  const setQuality = useGraphicsOptionsStore((s) => s.setQuality);
  const webglStatus = useTerrainRenderStore((s) => s.webglStatus);
  const recordGameplayData = useDevOptionsStore((s) => s.recordAiTrace);
  const setRecordGameplayData = useDevOptionsStore((s) => s.setRecordAiTrace);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [usage, setUsage] = useState<{ usage: number; quota: number } | null>(null);

  useEffect(() => {
    isPersisted().then(setPersisted);
    estimateUsage().then(setUsage);
  }, []);

  const handleVolumeChange = useCallback((value: number) => {
    setVolume(value);
    if (muted) setMuted(false);
  }, [muted, setMuted, setVolume]);

  return (
    <div className="mm-panel" data-dir={navDir}>
      <div className="mm-panel-inner">
        <div className="mm-panel-header">
          <button className="mm-back-btn" onClick={() => goPanel('ROOT', 'back')} aria-label={t('common.back')}>
            <IconChevronLeft size={20} />
          </button>
          <span className="mm-panel-title">{t('menu.options.title')}</span>
        </div>

        <div className="mm-options-scroll">
          <div>
            <div className="mm-slider-row-label">
              <span>{t('menu.options.music')}</span>
              <span className="mm-slider-row-pct">{t('menu.options.volumePct', { volume })}</span>
            </div>
            <input
              type="range"
              className="mm-slider"
              min={0}
              max={1}
              step={0.01}
              value={volume}
              onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
              aria-label={t('menu.options.musicVolume')}
            />
          </div>

          {/* Sound FX shares the same master volume — separate SFX volume can be wired
              once soundOptionsStore exposes a dedicated sfxVolume field. */}
          <div>
            <div className="mm-slider-row-label">
              <span>{t('menu.options.soundFx')}</span>
              <span className="mm-slider-row-pct">{t('menu.options.volumePct', { volume })}</span>
            </div>
            <input
              type="range"
              className="mm-slider"
              min={0}
              max={1}
              step={0.01}
              value={volume}
              onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
              aria-label={t('menu.options.soundFxVolume')}
            />
          </div>

          <div className="mm-options-divider" />

          <div className="mm-hints-row">
            <span className="mm-hints-label">{t('options.recordGameplayData')}</span>
            <button
              className={`mm-hints-toggle${recordGameplayData ? ' mm-hints-toggle--on' : ''}`}
              onClick={() => setRecordGameplayData(!recordGameplayData)}
              aria-pressed={recordGameplayData}
              aria-label={t('options.recordGameplayData')}
            >
              {t(recordGameplayData ? 'common.on' : 'common.off')}
            </button>
          </div>

          <div className="mm-options-divider" />

          <div>
            <div className="mm-field-label">{t('menu.options.hints')}</div>
            <HintsControls showReset />
          </div>

          <div className="mm-options-divider" />

          <div>
            <div className="mm-field-label">{t('options.display.title')}</div>
            <div className="mm-language-row">
              <span className="mm-field-label">{t('options.display.graphics')}</span>
              <div className="mm-language-buttons">
                {([
                  [GraphicsQuality.HIGH, 'options.display.graphicsHigh'],
                  [GraphicsQuality.SAVER, 'options.display.graphicsSaver'],
                  [GraphicsQuality.BASIC, 'options.display.graphicsBasic'],
                ] as const).map(([mode, label]) => {
                  const graphicsUnavailable = webglStatus !== 'ready';
                  const active = graphicsUnavailable ? mode === GraphicsQuality.BASIC : quality === mode;
                  return (
                    <button
                      key={mode}
                      className={`mm-language-btn${active ? ' mm-language-btn--active' : ''}`}
                      aria-pressed={active}
                      disabled={graphicsUnavailable && mode !== GraphicsQuality.BASIC}
                      onClick={() => setQuality(mode)}
                    >
                      {t(label)}
                    </button>
                  );
                })}
              </div>
              {webglStatus !== 'ready' && (
                <span className="mm-storage-usage">
                  {t(webglStatus === 'lost' ? 'options.display.graphicsLost' : 'options.display.graphicsUnavailable')}
                </span>
              )}
            </div>
            <div className="mm-hints-row">
              <span className="mm-hints-label">{t('options.display.reduceMotion')}</span>
              <button
                className={`mm-hints-toggle${reduceMotion ? ' mm-hints-toggle--on' : ''}`}
                onClick={() => setReduceMotion(!reduceMotion)}
                aria-pressed={reduceMotion}
                aria-label={t('options.display.reduceMotion')}
              >
                {t(reduceMotion ? 'common.on' : 'common.off')}
              </button>
            </div>
            <div className="mm-language-row">
              <span className="mm-field-label">{t('options.display.gridLines')}</span>
              <div className="mm-language-buttons">
                {([
                  [GridLineMode.OFF, 'common.off'],
                  [GridLineMode.FINE, 'options.display.gridFine'],
                  [GridLineMode.BOLD, 'options.display.gridBold'],
                ] as const).map(([mode, label]) => (
                  <button
                    key={mode}
                    className={`mm-language-btn${gridLines === mode ? ' mm-language-btn--active' : ''}`}
                    aria-pressed={gridLines === mode}
                    onClick={() => setGridLines(mode as GridLineMode)}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="mm-options-divider" />

          {RELEASE_LOCALES.length > 1 && (
            <>
              <div className="mm-language-row">
                <span className="mm-field-label">{t('options.language')}</span>
                <div className="mm-language-buttons">
                  {RELEASE_LOCALES.map((code) => (
                    <button
                      key={code}
                      className={`mm-language-btn${locale === code ? ' mm-language-btn--active' : ''}`}
                      aria-pressed={locale === code}
                      onClick={() => void useLocaleStore.getState().setLocale(code)}
                    >
                      {LOCALE_ENDONYMS[code]}
                    </button>
                  ))}
                </div>
              </div>
              <div className="mm-options-divider" />
            </>
          )}

          <div>
            <div className="mm-field-label">{t('menu.options.storage')}</div>
            <div className="mm-storage-card">
              <span className={`mm-storage-dot ${persisted ? 'mm-storage-dot--active' : 'mm-storage-dot--inactive'}`} />
              <div className="mm-storage-info">
                <div className="mm-storage-status">
                  {persisted === null
                    ? t('menu.options.checking')
                    : persisted
                    ? t('menu.options.durableStorage')
                    : t('menu.options.notPersisted')}
                </div>
                {usage && (
                  <div className="mm-storage-usage">
                    {t('menu.options.storageUsage', {
                      used: formatKilobytes(usage.usage),
                      quota: formatKilobytes(usage.quota),
                    })}
                  </div>
                )}
              </div>
            </div>

            <div className="mm-a2hs-note">
              {t('menu.options.installNote')}
              <br />
              <button
                className="mm-btn-install"
                onClick={promptInstall}
                disabled={isInstalled || !canInstall}
              >
                {t('menu.options.install')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// CHANGELOG PANEL
// ============================================================================

const CHANGELOG_CATEGORY_KEYS: Record<PlayerChangelogCategory, TextKey> = {
  new: 'menu.changelog.category.new',
  changed: 'menu.changelog.category.changed',
  fixed: 'menu.changelog.category.fixed',
};

function ChangelogDay({ day, expanded, seenAtOpen, onToggle }: {
  day: PlayerChangelogDay;
  expanded: boolean;
  seenAtOpen: string | null;
  onToggle: () => void;
}) {
  const { t, formatCalendarDate } = useText();
  const dayIsNew = day.entries.some(entry => isNewerThan(entry.version, seenAtOpen));
  let newIndex = 0;
  return (
    <section className="mm-changelog-day">
      <button className={`mm-changelog-day-head${dayIsNew ? ' mm-changelog-day-head--new' : ''}`} aria-expanded={expanded} onClick={onToggle}>
        <span className="mm-changelog-day-date">{formatCalendarDate(day.date)}</span>
        <span className="mm-changelog-day-count">{t('menu.changelog.dayCount', { count: day.entries.length })}</span>
        {dayIsNew && <AttentionBadge className="attention-badge--inline" label={t('menu.changelog.unseen')} />}
        <span className={`mm-changelog-chevron${expanded ? ' mm-changelog-chevron--open' : ''}`}><IconChevronRight size={17} /></span>
      </button>
      <div className={`mm-changelog-day-body${expanded ? ' mm-changelog-day-body--open' : ''}`} inert={!expanded}>
        <div className="mm-changelog-day-clip">
          <ul className="mm-changelog-entries">
            {day.entries.map(entry => {
              const isNew = isNewerThan(entry.version, seenAtOpen);
              const index = isNew ? newIndex++ : 0;
              const category = t(CHANGELOG_CATEGORY_KEYS[entry.category]);
              return (
                <li key={entry.version} className={`mm-changelog-entry${isNew ? ' mm-changelog-entry--new' : ''}`} style={isNew ? { '--mm-changelog-index': index } as CSSProperties : undefined}>
                  <span className={`mm-changelog-cat mm-changelog-cat--${entry.category}`} role="img" aria-label={category} title={category}>
                    {entry.category === 'new' ? <IconSparkle size={18} /> : entry.category === 'changed' ? <IconArrows /> : <IconWrench />}
                  </span>
                  <div className="mm-changelog-entry-body">
                    <div className="mm-changelog-entry-head">
                      <span className="mm-changelog-entry-title">{entry.title}</span>
                      {isNew && <span className="mm-changelog-new-pill">{t('menu.changelog.newEntry')}</span>}
                    </div>
                    <p className="mm-changelog-entry-text">{entry.text}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </section>
  );
}

function ChangelogPanel() {
  const { t } = useText();
  const goPanel = useMenuStore(s => s.goPanel);
  const navDir = useMenuStore(s => s.navDir);
  const entries = useChangelogStore(s => s.entries);
  const loadStatus = useChangelogStore(s => s.loadStatus);
  const [seenAtOpen] = useState(() => useChangelogStore.getState().lastSeenVersion);
  const [openDays, setOpenDays] = useState<ReadonlySet<string> | null>(null);
  const days = useMemo(() => groupChangelogByDay(entries ?? []), [entries]);
  const effectiveOpenDays = openDays ?? new Set(days[0] ? [days[0].date] : []);
  useEffect(() => {
    if (loadStatus === 'ready') useChangelogStore.getState().markAllSeen();
  }, [loadStatus]);
  const toggle = (date: string) => {
    setOpenDays(current => {
      const next = new Set(current ?? (days[0] ? [days[0].date] : []));
      if (next.has(date)) next.delete(date);
      else next.add(date);
      return next;
    });
  };
  return (
    <div className="mm-panel" data-dir={navDir}>
      <div className="mm-panel-inner">
        <div className="mm-panel-header">
          <button className="mm-back-btn" onClick={() => goPanel('ROOT', 'back')} aria-label={t('common.back')}><IconChevronLeft /></button>
          <div className="mm-panel-title">{t('menu.changelog.title')}</div>
        </div>
        <div className="mm-changelog-scroll">
          {(loadStatus === 'idle' || loadStatus === 'loading') && <div className="mm-load-empty">{t('menu.changelog.loading')}</div>}
          {loadStatus === 'error' && <div className="mm-load-empty">{t('menu.changelog.loadError')}</div>}
          {loadStatus === 'ready' && days.length === 0 && <div className="mm-load-empty">{t('menu.changelog.empty')}</div>}
          {loadStatus === 'ready' && days.map(day => <ChangelogDay key={day.date} day={day} expanded={effectiveOpenDays.has(day.date)} seenAtOpen={seenAtOpen} onToggle={() => toggle(day.date)} />)}
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// MAIN MENU
// ============================================================================

export default function MainMenu({
  canInstall,
  isInstalled,
  promptInstall,
}: {
  canInstall: boolean;
  isInstalled: boolean;
  promptInstall: () => void;
}) {
  const panel = useMenuStore((s) => s.panel);
  const goPanel = useMenuStore((s) => s.goPanel);
  const navDir = useMenuStore((s) => s.navDir);
  const { t } = useText();
  const [hasSave, setHasSave] = useState(false);
  const [newestSlot, setNewestSlot] = useState<SaveSlotMeta | null>(null);
  const noIdb = !idbAvailable();
  const menuBgSrc = getBaseAssetUrl('assets/menu_bg.png');

  useBackDismiss(() => goPanel('ROOT', 'back'), BACK_PRIORITY.MAIN_MENU, panel !== 'ROOT');

  // Play menu music.
  useMenuMusic();

  // Migrate legacy localStorage save on first mount.
  useEffect(() => {
    migrateLegacyIfPresent().catch(() => undefined);
  }, []);
  useEffect(() => { void useChangelogStore.getState().ensureLoaded(); }, []);

  // Refresh save info whenever we return to ROOT.
  useEffect(() => {
    listSlots().then((slots) => {
      setHasSave(slots.length > 0);
      setNewestSlot(slots[0] ?? null);
    });
  }, [panel]);

  return (
    <div className="mm-stage">
      {/* Background art */}
      <div className="mm-bg" style={{ backgroundImage: `url("${menuBgSrc}")` }} />

      {/* Legibility scrims */}
      <div className="mm-scrim mm-scrim-1" />
      <div className="mm-scrim mm-scrim-2" />
      <div className="mm-scrim mm-scrim-3" />

      {/* Ambient magic motes */}
      <div className="mm-motes" aria-hidden="true">
        <div className="mm-mote mm-mote-a" />
        <div className="mm-mote mm-mote-b" />
        <div className="mm-mote mm-mote-c" />
        <div className="mm-mote mm-mote-d" />
        <div className="mm-mote mm-mote-e" />
        <div className="mm-mote mm-mote-f" />
        <div className="mm-mote mm-mote-g" />
        <div className="mm-mote mm-mote-h" />
      </div>

      {/* ROOT content (always visible behind panels) */}
      <div className="mm-root-content">
        {noIdb && (
          <div className="mm-root-notice">
            {t('menu.main.saveUnavailable')}
          </div>
        )}
        <RootPanel hasSave={hasSave} newestSlot={newestSlot} />
      </div>

      {/* Sub-panel overlays */}
      {panel === 'NEW' && <NewPanel key={`NEW-${navDir}`} />}
      {panel === 'LOAD' && <LoadPanel key={`LOAD-${navDir}`} />}
      {panel === 'OPTIONS' && (
        <OptionsPanel
          key={`OPTIONS-${navDir}`}
          canInstall={canInstall}
          isInstalled={isInstalled}
          promptInstall={promptInstall}
        />
      )}
      {panel === 'CHANGELOG' && <ChangelogPanel key={`CHANGELOG-${navDir}`} />}
    </div>
  );
}
