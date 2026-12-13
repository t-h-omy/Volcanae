import { describe, expect, it } from 'vitest';
import HUD_TSX from '../components/HUD.tsx?raw';
import MAIN_MENU_TSX from '../components/MainMenu.tsx?raw';
import EXPORT_CONTROLS_TSX from '../components/AiTraceExportControls.tsx?raw';

const devOptions = HUD_TSX.slice(
  HUD_TSX.indexOf('function DevOptionsOverlay('),
  HUD_TSX.indexOf('/* eslint-enable no-restricted-syntax */', HUD_TSX.indexOf('function DevOptionsOverlay(')),
);

describe('AI trace UI contracts', () => {
  it('keeps trace export tools in Developer Options without a recording checkbox or HUD badge', () => {
    expect(devOptions).toContain('const [traceMenuOpen, setTraceMenuOpen] = useState(false)');
    expect(devOptions).toContain('onClick={() => setTraceMenuOpen(true)}>📼 AI Trace');
    expect(devOptions).not.toContain('setRecordAiTrace');
    expect(devOptions).not.toContain('Record AI decisions');
    expect(HUD_TSX).not.toContain('<AiTraceBadge');
    expect(HUD_TSX).not.toContain('EndScreenAiTraceExport');
    expect(HUD_TSX).toContain("t('options.recordGameplayData')");
    expect(MAIN_MENU_TSX).toContain("t('options.recordGameplayData')");
    expect(EXPORT_CONTROLS_TSX).toContain("handleExport('noTerms')");
    expect(EXPORT_CONTROLS_TSX).toContain("handleExport('flaggedOnly')");
  });

  it('uses the same single save-data export control for victory and defeat', () => {
    const gameOver = HUD_TSX.slice(
      HUD_TSX.indexOf('function GameOverOverlay()'),
      HUD_TSX.indexOf('function VictoryOverlay()'),
    );
    const victory = HUD_TSX.slice(
      HUD_TSX.indexOf('function VictoryOverlay()'),
      HUD_TSX.indexOf('// GAME INTRO POPUP'),
    );
    expect(gameOver.match(/<EndGameExportButton /g)).toHaveLength(1);
    expect(victory.match(/<EndGameExportButton /g)).toHaveLength(1);
    expect(HUD_TSX).toContain("hud.gameOver.saveGameData");
    expect(HUD_TSX).not.toContain('EndScreenAiTraceExport');
  });

  it('keeps current trace details and finished runs in the Developer Options submenu', () => {
    const submenu = devOptions.slice(
      devOptions.indexOf('{traceMenuOpen && ('),
      devOptions.lastIndexOf('{!traceMenuOpen && ('),
    );
    expect(submenu).toContain('<AiTraceExportControls slotId={activeSaveId} />');
    expect(submenu).toContain('Finished runs');
    expect(submenu).toContain('onClick={() => setTraceMenuOpen(false)}>Back to Dev Options');
    expect(devOptions).toContain('if (traceMenuOpen) setTraceMenuOpen(false)');
    expect(devOptions).toContain('if (traceMenuOpen) void refreshTraceState()');
    expect(devOptions).toContain(`const handleDevOptionsBack = useCallback(() => {
    if (traceMenuOpen) setTraceMenuOpen(false);
    else onClose();
  }, [onClose, traceMenuOpen]);`);
    expect(devOptions).toContain('useBackDismiss(handleDevOptionsBack, BACK_PRIORITY.DEV_OVERLAY)');
  });
});
