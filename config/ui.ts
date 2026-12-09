/**
 * UI configuration for Volcanae.
 * Floater sizes, font sizes, popup timings, and other HUD constants.
 * Pure presentation values - no gameplay logic depends on these.
 */

export const UI = {
  LOADING_TIMEOUT_MS: 15000,
  LOADING_RESUME_DELAY_MS: 150,
  LOADING_FADE_MS: 200,
  /** Keep export URLs alive until the browser has started the download. */
  EXPORT_URL_REVOKE_DELAY_MS: 60_000,
  /** Absolute minimum font size used by FitText (px) */
  FIT_TEXT_MIN_FONT_SIZE_PX: 9,
  /** Minimum FitText font size as a proportion of its CSS font size */
  FIT_TEXT_MIN_SCALE: 0.75,
  /** Font-size decrement between FitText measurement candidates (px) */
  FIT_TEXT_STEP_PX: 0.5,
  /** FitText measurement tolerance and resize threshold (px) */
  FIT_TEXT_TOLERANCE_PX: 0.5,
  /** Line-height multiplier used when the computed value is normal */
  FIT_TEXT_FALLBACK_LINE_HEIGHT: 1.2,
  /** Default maximum number of lines for FitText */
  FIT_TEXT_DEFAULT_MAX_LINES: 1,
  /** Maximum number of lines for tech tree node names */
  TECH_NODE_NAME_MAX_LINES: 2,
  /** Width of tech tree nodes (px). */
  TECH_TREE_NODE_WIDTH_PX: 130,
  /** Height of tech tree nodes (px). */
  TECH_TREE_NODE_HEIGHT_PX: 60,
  /** Horizontal space between tech tree siblings (px). */
  TECH_TREE_H_GAP_PX: 24,
  /** Vertical space between tech tree depth columns (px). */
  TECH_TREE_V_GAP_PX: 80,
  /** Padding around the tech tree layout (px). */
  TECH_TREE_LAYOUT_PADDING_PX: 40,
  /** Extra space below the tech tree for the detail sheet (px). */
  TECH_TREE_LAYOUT_BOTTOM_PAD_PX: 300,
  /** Padding around the bounding box of each magic-path subtree aura (px). */
  TECH_TREE_PATH_AURA_PAD_PX: 36,
  /** Horizontal Bezier control-point offset as a share of edge dx. */
  TECH_TREE_EDGE_CURVE_FACTOR: 0.5,
  /** Number of ambient motes rendered in the tech tree overlay. */
  TECH_TREE_MOTE_COUNT: 6,
  /** Total lifetime of a damage number before removal */
  DAMAGE_FLOAT_DURATION_MS: 2500,
  /** How far upward the number floats (half a tile height) */
  DAMAGE_FLOAT_RISE_PX: 20,
  /** Font size for damage/general floaters (px) */
  DAMAGE_FLOATER_FONT_SIZE_PX: 14,
  /** Font size for level-up floaters (px) — larger for emphasis */
  LEVEL_UP_FLOATER_FONT_SIZE_PX: 16,
  /** Font size for XP-gain floaters (px) — smaller/subtler */
  XP_FLOATER_FONT_SIZE_PX: 12,
  /** Font size for ember-level source floaters (px) */
  EMBER_LEVEL_FLOATER_FONT_SIZE_PX: 13,
  /** Duration of the ember-level floater pulse animation (ms) */
  EMBER_LEVEL_FLOATER_PULSE_MS: 600,
  /** Font size for the HP number shown above a unit (px) */
  UNIT_HP_TEXT_FONT_SIZE_PX: 8,
  /** Duration of the bounce animation on the capture-ready indicator */
  CAPTURE_INDICATOR_BOUNCE_DURATION_MS: 700,
  /** How long the turn label is fully visible before fading out */
  TURN_POPUP_DISPLAY_MS: 2000,
  /** Duration of the turn popup fade-out */
  TURN_POPUP_FADE_MS: 400,
} as const;

/** Authoring limits for player changelog entries (`src/changelog/playerChangelog.json`). */
export const CHANGELOG_UI = {
  /** Maximum characters of an entry title. */
  TITLE_MAX_CHARS: 40,
  /** Maximum characters of an entry sentence. */
  TEXT_MAX_CHARS: 160,
} as const;
