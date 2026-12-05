import { useEffect, useCallback, useState, useRef } from 'react'
import { useGameStore } from './gameStore'
import { useMenuStore } from './menuStore'
import { useAnimationEngine } from './useAnimationEngine'
import { useMusicPlayer } from './useMusicPlayer'
import { preloadAssets, redecodeAssets } from './assetLoader'
import { startLoadingGate, waitForAnimationFrames, waitForTerrainReady } from './loadingGate'
import { whenStatusVariantsSettled } from './statusSpriteVariants'
import { useTerrainRenderStore } from './terrain/terrainRenderStore'
import LoadingOverlay from './components/LoadingOverlay'
import { GamePhase } from './types'
import { UI } from '../config/ui'
import GridRenderer from './components/GridRenderer'
import HUD from './components/HUD'
import FlyToHudLayer from './components/FlyToHudLayer'
import MainMenu from './components/MainMenu'
import { useText } from './i18n/useText'
import { useReduceMotionClass } from './graphicsOptionsStore'
import './App.css'

function isAppInstalled(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches
    || (window.navigator as Navigator & { standalone?: boolean }).standalone === true
}

/**
 * Captures the `beforeinstallprompt` event for Add to Home Screen support.
 * Returns a trigger function and booleans indicating availability and install state.
 */
function useA2HS(): { canInstall: boolean; isInstalled: boolean; promptInstall: () => void } {
  const deferredPrompt = useRef<BeforeInstallPromptEvent | null>(null);
  const [canInstall, setCanInstall] = useState(false);
  const [isInstalled, setIsInstalled] = useState(() => isAppInstalled());

  useEffect(() => {
    const mediaQuery = window.matchMedia('(display-mode: standalone)');
    const syncInstalledState = () => {
      const installed = isAppInstalled();
      setIsInstalled(installed);
      if (installed) {
        deferredPrompt.current = null;
        setCanInstall(false);
      }
    };
    const handler = (e: Event) => {
      e.preventDefault();
      deferredPrompt.current = e as BeforeInstallPromptEvent;
      setCanInstall(!isAppInstalled());
    };
    const handleInstalled = () => syncInstalledState();
    syncInstalledState();
    window.addEventListener('beforeinstallprompt', handler);
    window.addEventListener('appinstalled', handleInstalled);
    mediaQuery.addEventListener('change', syncInstalledState);
    return () => {
      window.removeEventListener('beforeinstallprompt', handler);
      window.removeEventListener('appinstalled', handleInstalled);
      mediaQuery.removeEventListener('change', syncInstalledState);
    };
  }, []);

  const promptInstall = useCallback(() => {
    if (!deferredPrompt.current || isInstalled) return;
    deferredPrompt.current?.prompt();
    deferredPrompt.current = null;
    setCanInstall(false);
  }, [isInstalled]);

  return { canInstall, isInstalled, promptInstall };
}

/** The in-game view: grid, HUD, music, animation engine, turn popup. */
function Game({ canInstall, promptInstall }: { canInstall: boolean; promptInstall: () => void }) {
  const { t } = useText();
  const phase = useGameStore((s) => s.phase);
  const turn = useGameStore((s) => s.turn);
  const [popupTurn, setPopupTurn] = useState<number | null>(null);
  const [assetsReady, setAssetsReady] = useState(false);
  const [gameReady, setGameReady] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const mountedRef = useRef<(() => void) | null>(null);
  const resumeRef = useRef<(() => void) | null>(null);

  // Initialize animation engine
  useAnimationEngine();

  // Background music
  useMusicPlayer();

  useEffect(() => {
    return startLoadingGate(async (signal) => {
      const mounted = new Promise<void>((resolve) => {
        mountedRef.current = resolve;
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      await preloadAssets();
      if (signal.aborted) return;
      setAssetsReady(true);
      await mounted;
      if (signal.aborted) return;
      await waitForAnimationFrames(signal);
      await Promise.all([
        document.fonts?.ready,
        whenStatusVariantsSettled(),
        waitForTerrainReady(signal),
      ]);
      await waitForAnimationFrames(signal);
    }, () => {
      setAssetsReady(true);
      setGameReady(true);
    }, () => {});
  }, []);

  useEffect(() => {
    if (assetsReady && phase) mountedRef.current?.();
  }, [assetsReady, phase]);

  useEffect(() => {
    if (!gameReady) return;
    const restore = (immediate = false) => {
      resumeRef.current?.();
      if (immediate) setRestoring(true);
      resumeRef.current = startLoadingGate(async (signal) => {
        await Promise.all([redecodeAssets(), waitForTerrainReady(signal)]);
        await waitForAnimationFrames(signal);
      }, () => setRestoring(false), () => setRestoring(true),
      immediate ? 0 : UI.LOADING_RESUME_DELAY_MS);
    };
    const onVisible = () => {
      if (!document.hidden) restore(useTerrainRenderStore.getState().contextPending);
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) restore(useTerrainRenderStore.getState().contextPending);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onPageShow);
    const unsubscribe = useTerrainRenderStore.subscribe((state, previous) => {
      if (state.contextPending && !previous.contextPending) restore(true);
    });
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onPageShow);
      unsubscribe();
      resumeRef.current?.();
    };
  }, [gameReady]);

  const lastAnnouncedTurnRef = useRef(0);

  useEffect(() => {
    if (turn <= 1) lastAnnouncedTurnRef.current = 0;
    if (gameReady && phase === GamePhase.PLAYER_TURN && turn > 1 && turn !== lastAnnouncedTurnRef.current) {
      lastAnnouncedTurnRef.current = turn;
      const showTimer = setTimeout(() => setPopupTurn(turn), 0);
      return () => clearTimeout(showTimer);
    }
  }, [phase, turn, gameReady]);

  useEffect(() => {
    if (popupTurn === null) return;
    const hideTimer = setTimeout(
      () => setPopupTurn(null),
      UI.TURN_POPUP_DISPLAY_MS + UI.TURN_POPUP_FADE_MS,
    );
    return () => clearTimeout(hideTimer);
  }, [popupTurn]);

  return (
    <div className="app-container">
      {assetsReady && phase ? (
        <>
          <GridRenderer />
          <HUD popupTurn={popupTurn} />
          <FlyToHudLayer />
          {canInstall && (
            <button className="a2hs-btn" onClick={promptInstall}>
              📲 {t('app.install')}
            </button>
          )}
        </>
      ) : null}
      <LoadingOverlay visible={!gameReady || restoring} />
    </div>
  );
}

function App() {
  useReduceMotionClass();
  const screen = useMenuStore((s) => s.screen);
  const { canInstall, isInstalled, promptInstall } = useA2HS();

  return screen === 'MENU'
    ? <MainMenu canInstall={canInstall} isInstalled={isInstalled} promptInstall={promptInstall} />
    : <Game canInstall={canInstall} promptInstall={promptInstall} />;
}

export default App

/**
 * Type augmentation for the beforeinstallprompt event (non-standard).
 */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
}
