import { describe, expect, it } from 'vitest';
import badgeCss from '../components/AttentionBadge.css?raw';
import hudCss from '../components/HUD.css?raw';

describe('shared attention badge', () => {
  it('owns the badge and pulse animation used by the tech tree button', () => {
    expect(badgeCss).toContain('.attention-badge');
    expect(badgeCss).toContain('@keyframes pulse-attention');
    expect(hudCss).not.toContain('.hud-tech-tree-badge');
    expect(hudCss).not.toContain('@keyframes pulse-attention');
    expect(hudCss).toMatch(/\.hud-tech-tree-btn--notify\s*\{[^}]*pulse-attention/s);
  });
});
