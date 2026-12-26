import { describe, expect, it } from 'vitest';
import HUD_TSX from '../components/HUD.tsx?raw';
import HUD_CSS from '../components/HUD.css?raw';
import { BACK_PRIORITY } from '../backNavigation';

const selectedPanel = HUD_TSX.slice(
  HUD_TSX.indexOf('function SelectedUnitPanel('),
  HUD_TSX.indexOf('// CONSTRUCTION PANEL'),
);
const bottomBar = HUD_TSX.slice(
  HUD_TSX.indexOf('function BottomBar('),
  HUD_TSX.indexOf('// GAME OVER / VICTORY OVERLAYS'),
);
const mobileStyles = HUD_CSS.slice(HUD_CSS.indexOf('@media (max-width: 768px)'));

describe('Mage Spell Book UI contract', () => {
  it('starts closed and resets on unit selection or turn changes', () => {
    expect(bottomBar).toContain('const [isSpellBookOpen, setIsSpellBookOpen] = useState(false)');
    expect(bottomBar).toContain('useLayoutEffect(() => {');
    expect(bottomBar).toMatch(/setIsSpellBookOpen\(false\);\s*\}, \[selectedUnitId, turn, phase\]\)/);
    expect(selectedPanel).toContain('spellBookOpen: boolean');
    expect(selectedPanel).toContain('aria-expanded={spellBookOpen}');
    expect(selectedPanel).toContain('{spellBookOpen && (');
  });

  it('uses back dismissal and closes the book before spell targeting begins', () => {
    expect(BACK_PRIORITY.SPELL_BOOK).toBeGreaterThan(BACK_PRIORITY.HUD_MODAL);
    expect(bottomBar).toContain('useBackDismiss(() => setIsSpellBookOpen(false), BACK_PRIORITY.SPELL_BOOK, spellBookFocusActive)');
    expect(selectedPanel).toMatch(/onSpellBookOpenChange\(false\);\s*startSpellCast\(unit\.id, spellId\)/);
    expect(selectedPanel).toContain('hud-spell-cast-panel');
    expect(selectedPanel).toContain('onClick={() => cancelSpellCast()}');
  });

  it('retains localized spell names and descriptions, costs, affordability states, and Crystal Tower confirmation', () => {
    expect(selectedPanel).toContain('castableSpellIds.filter((id) => id !== SpellId.CRYSTAL_TOWER)');
    expect(selectedPanel).toContain('spellName(spellId)');
    expect(selectedPanel).toContain('spellDesc(spellId)');
    expect(selectedPanel).toContain('hud-spell-book-description');
    expect(selectedPanel).toContain('hud-spell-btn-cost');
    expect(selectedPanel).toContain('disabled={!canCast}');
    expect(selectedPanel).toContain('disabled={!canCast || crystalTowerBlocked}');
    expect(selectedPanel).toContain('setConfirmCrystalTower(true)');
    expect(selectedPanel).toContain('t(\'hud.unitPanel.mageConsumedForTower\')');
    expect(selectedPanel).toContain('t(\'hud.unitPanel.buildCrystalTower\')');
  });

  it('keeps path visuals and limits the list to a native scroll region on mobile', () => {
    expect(selectedPanel).toContain('hud-spell-panel--${magePath.toLowerCase()}');
    expect(selectedPanel).toContain('hud.unitPanel.casts');
    expect(mobileStyles).toContain('.hud-spell-book-options {');
    const listRule = mobileStyles.match(/\.hud-spell-book-options \{([^}]*)\}/)?.[1] ?? '';
    expect(listRule).toContain('max-height: 215px');
    const fullListRuleStart = HUD_CSS.lastIndexOf('.hud-spell-book-options {');
    const fullListRule = HUD_CSS.slice(fullListRuleStart, HUD_CSS.indexOf('}', fullListRuleStart));
    const entryRule = HUD_CSS.match(/\.hud-spell-book-entry \{([^}]*)\}/)?.[1] ?? '';
    expect(fullListRule).toContain('flex-wrap: nowrap');
    expect(entryRule).toContain('flex-shrink: 0');
    expect(fullListRule).toContain('overflow-y: auto');
    expect(fullListRule).toContain('overscroll-behavior: contain');
    expect(fullListRule).toContain('touch-action: pan-y');
    expect(HUD_CSS).toMatch(/\.hud-spell-book-options \{[^}]*max-height: 50vh;[^}]*overflow-y: auto;[^}]*touch-action: pan-y;/);
    expect(mobileStyles).toContain('.hud-bottom-bar--spellbook-focus > .hud-turn-controls');
  });
});
