/**
 * Input configuration for Volcanae.
 * Touch/pointer interaction constants (swipe inertia, velocity thresholds).
 * Pure presentation values - no gameplay logic depends on these.
 */

export const INPUT = {
  /** Touch pan activation distance from pointer-down in CSS pixels, independent of zoom */
  TOUCH_DRAG_THRESHOLD_PX: 10,
  /** Inertia friction multiplier applied per animation frame (0-1, closer to 1 = longer glide) */
  SWIPE_FRICTION: 0.95,
  /** Minimum velocity (px/ms) below which inertia stops */
  SWIPE_MIN_VELOCITY: 0.01,
  /** Delay before syncing the back guard, batching overlay registration churn */
  BACK_GUARD_SYNC_DELAY_MS: 0,
  /** history.state key marking the back guard entry */
  BACK_GUARD_STATE_KEY: 'volcanaeBackGuard',
} as const;
