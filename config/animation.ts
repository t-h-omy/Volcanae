/**
 * Animation configuration for Volcanae.
 * Timing, duration, and keyframe constants for all animated effects.
 * Pure presentation values - no gameplay logic depends on these.
 */

export const ANIMATION = {
  GRAVE_ZONE_CYCLE_MS: 5000,
  GRAVE_ZONE_X_OFFSET_MS: 700,
  GRAVE_ZONE_Y_OFFSET_MS: 1100,
  GRAVE_ZONE_ENTER_MS: 500,
  GRAVE_ZONE_ENTER_STAGGER_MS: 120,
  GRAVE_ZONE_LEAVE_MS: 500,
  EMBER_ROT_DAMAGE_VFX_MS: 600,
  SOUL_WISP_LINE_MS: 900,
  SOUL_WISP_STAGGER_MS: 90,
  SOUL_WISP_SWAY_PATTERN: [0, 0.18, -0.12, 0.2, -0.08, 0],
  SOUL_WISP_STRAND_OFFSETS: [-0.07, 0.06],
  UNIT_RISE_MS: 700,
  /** Ambient Berserk pulse cycle. */
  BERSERK_PULSE_CYCLE_MS: 2800,
  /** Blood Rush transfer line duration. */
  BLOOD_RUSH_LINE_MS: 420,
  /** Delay between Blood Rush transfers to neighboring units. */
  BLOOD_RUSH_LINE_STAGGER_MS: 110,
  /** Blood Rush arrival flash duration. */
  BLOOD_RUSH_RECIPIENT_FLASH_MS: 500,
  /** Ambient Deathless pulse cycle. */
  DEATHLESS_PULSE_CYCLE_MS: 2800,
  /** Final-turn Deathless pulse cycle, always at least two seconds. */
  DEATHLESS_FINAL_PULSE_CYCLE_MS: 2000,
  /** Ambient Crystalline tile glint cycle. */
  CRYSTALLINE_GLINT_CYCLE_MS: 6000,
  /** Coordinate multipliers stagger Crystalline glints across neighboring tiles. */
  CRYSTALLINE_GLINT_X_OFFSET_MS: 1301,
  CRYSTALLINE_GLINT_Y_OFFSET_MS: 2137,
  /** Cubic Bezier easing for the shader fog retreat. */
  FOG_LIFT_EASE_BEZIER: [0.3, 0, 0.2, 1],
  /** Deeper rows than this lift together with this row. */
  FOG_LIFT_MAX_DEPTH: 4,
  /** Delay between the center and each arm of the Crystallize cast effect. */
  CRYSTALLINE_APPLIED_STAGGER_MS: 120,
  /** Duration of each Crystallize tile burst. */
  CRYSTALLINE_APPLIED_VFX_MS: 580,
  /** Time for viewport to pan to a new target position */
  CAMERA_MOVE_DURATION_MS: 220,
  /** Easing of camera moves, equal to CSS ease-in-out (cubic-bezier control points x1, y1, x2, y2). */
  CAMERA_EASE_BEZIER: [0.42, 0, 0.58, 1],
  /** Pause after camera arrives, before action executes */
  PRE_ACTION_IDLE_MS: 80,
  /** Pause after action resolves, before moving to next event */
  POST_ACTION_IDLE_MS: 250,
  /** Minimum time to show a result before leaving its location. */
  CAMERA_RESULT_HOLD_MS: 700,
  /** Minimum time to show the resolved combat result before leaving. */
  CAMERA_COMBAT_HOLD_MS: 450,
  /** Duration of the moving lava front. */
  LAVA_FLOW_MS: 900,
  /** Duration of the fire engulfing objects and units on the lava row. */
  LAVA_ENGULF_MS: 700,
  /** Duration of the fire silhouette sinking and going out. */
  LAVA_BURNOUT_MS: 500,
  /** Number of sparks in the lava engulf effect. */
  LAVA_ENGULF_SPARK_COUNT: 5,
  /** Delay between sparks in the lava engulf effect. */
  LAVA_ENGULF_SPARK_STAGGER_MS: 180,
  /** Pause after a unit spawns before moving to next event */
  SPAWN_PAUSE_MS: 300,
  /** Melee lunge out + snap back total duration (ms) */
  MELEE_LUNGE_DURATION_MS: 260,
  /** Ranged projectile travel time per tile (ms) */
  RANGED_PROJECTILE_MS_PER_TILE: 80,
  /** Minimum ranged projectile travel time (ms) */
  RANGED_PROJECTILE_MIN_MS: 200,
  /** Maximum ranged projectile travel time (ms) */
  RANGED_PROJECTILE_MAX_MS: 700,
  /** Travel time for projectile impacts while reduced motion is enabled (ms). */
  RANGED_PROJECTILE_REDUCED_MS: 120,
  /** Ranged attacker recoil duration (ms) */
  RANGED_RECOIL_DURATION_MS: 180,
  /** Ice-slide animation: how long the unit pauses visually on the frozen tile (ms) */
  SLIDE_PAUSE_MS: 100,
  /** Ice-slide animation: travel duration from frozen tile to slide destination (ms) */
  SLIDE_DURATION_MS: 300,
  /** Hit shake duration (ms) */
  HIT_SHAKE_DURATION_MS: 280,
  /** Die skull-flash duration (ms) */
  DIE_FLASH_DURATION_MS: 450,
  /** Die fade-out duration (ms) */
  DIE_FADE_DURATION_MS: 200,
  /** Minimum camera hold for the lost-roost death label (ms). */
  ROOST_LOST_FLOATER_HOLD_MS: 1500,
  /** Level-up golden pulse animation duration (ms) */
  LEVEL_UP_ANIM_DURATION_MS: 1000,
  /** Enemy level-up burst and label duration. */
  ENEMY_LEVEL_UP_DURATION_MS: 1200,
  /** XP-gain sparkle animation duration (ms) — shorter/subtler than level-up */
  XP_GAIN_ANIM_DURATION_MS: 600,
  /** Crystal Chamber activation VFX duration (ms) */
  CRYSTAL_ACTIVATE_VFX_DURATION_MS: 1200,
  /** Chamber Healing activation VFX duration (ms) */
  CHAMBER_HEALING_VFX_DURATION_MS: 1200,
  /** Duration of the Gravestone appearance effect in milliseconds */
  GRAVESTONE_RISE_MS: 900,
  /** Duration of Gravestone consumption sinking and dust VFX. */
  GRAVESTONE_CONSUMED_MS: 800,
  /** Brief charge at a resonance source before the wave releases. */
  RESONANCE_ORIGIN_CHARGE_MS: 420,
  /** Travel time for each tile of a resonance link. */
  RESONANCE_LINK_MS_PER_TILE: 110,
  /** Minimum duration of a resonance link pulse. */
  RESONANCE_LINK_MIN_MS: 320,
  /** Duration of an individual resonance arrival impact. */
  RESONANCE_NODE_IMPACT_MS: 650,
  /** Minimum impact duration for deep resonance networks. */
  RESONANCE_NODE_IMPACT_MIN_MS: 260,
  /** Arrival-impact duration removed per network hop. */
  RESONANCE_NODE_IMPACT_DEPTH_REDUCTION_MS: 15,
  /** Stagger between same-depth resonance branches. */
  RESONANCE_BRANCH_STAGGER_MS: 55,
  /** Duration for every resonance overview zoom move, including opening, tracking, and closing. */
  RESONANCE_CAMERA_MOVE_DURATION_MS: 520,
  /** Camera pan threshold for tracking the resonance wavefront, in tiles. */
  RESONANCE_CAMERA_TRACK_DISTANCE_TILES: 2,
  /** Normalized perpendicular offsets for the jagged resonance bolt. */
  RESONANCE_BOLT_JAG_PATTERN: [0, 0.72, -0.68, 0.56, -0.78, 0.48, 0] as const,
  /** Maximum perpendicular bolt displacement, in tile widths. */
  RESONANCE_BOLT_JAGGEDNESS_TILES: 0.16,
  /** Lightning fork length, in tile widths. */
  RESONANCE_BOLT_BRANCH_LENGTH_TILES: 0.24,
  /** Forward reach of each lightning fork as a fraction of its side reach. */
  RESONANCE_BOLT_BRANCH_FORWARD_RATIO: 0.45,
  /** Positions of lightning forks along the bolt. */
  RESONANCE_BOLT_BRANCH_POSITION_RATIOS: [0.33, 0.67] as const,
  /** Shockwave scale for the resonance origin. */
  RESONANCE_ORIGIN_SHOCKWAVE_SCALE: 7,
  /** Shockwave scale for a Crystal Chamber arrival. */
  RESONANCE_CHAMBER_SHOCKWAVE_SCALE: 3.5,
  /** Shockwave scale for a Crystal Cave arrival. */
  RESONANCE_CAVE_SHOCKWAVE_SCALE: 4.5,
  /** Level-up pulse: peak scale at 20% keyframe */
  LEVEL_UP_SCALE_PEAK: 1.35,
  /** Level-up pulse: mid scale at 50% keyframe */
  LEVEL_UP_SCALE_MID1: 1.1,
  /** Level-up pulse: mid scale at 80% keyframe */
  LEVEL_UP_SCALE_MID2: 1.2,
  /** Level-up pulse: peak brightness at 20% keyframe */
  LEVEL_UP_BRIGHTNESS_PEAK: 1.8,
  /** Level-up pulse: mid brightness at 50% keyframe */
  LEVEL_UP_BRIGHTNESS_MID1: 1.4,
  /** Level-up pulse: mid brightness at 80% keyframe */
  LEVEL_UP_BRIGHTNESS_MID2: 1.6,
  /** Level-up pulse: peak drop-shadow blur (px) at 20% keyframe */
  LEVEL_UP_GLOW_PEAK_PX: 8,
  /** Level-up pulse: mid drop-shadow blur (px) at 50% keyframe */
  LEVEL_UP_GLOW_MID1_PX: 5,
  /** Level-up pulse: mid drop-shadow blur (px) at 80% keyframe */
  LEVEL_UP_GLOW_MID2_PX: 6,
  /** Duration of the sanctum radial burst VFX on the building tile (ms) */
  ZONE_CLEARED_SANCTUM_SHATTER_MS: 800,
  /** Duration of each individual expanding shockwave ring (ms) */
  ZONE_CLEARED_SHOCKWAVE_MS: 700,
  /** Stagger delay between per-tile cleared-entity flash bursts (ms) */
  ZONE_CLEARED_TILE_FLASH_STAGGER_MS: 60,
  /** Duration of each per-tile flash burst (ms) */
  ZONE_CLEARED_TILE_FLASH_MS: 500,
  /** How long to wait after all VFX settle before showing the popup (ms) */
  ZONE_CLEARED_SETTLE_MS: 200,
  /** Duration of the expanding shockwave ring for an Emberling explosion (ms) */
  EXPLOSION_SHOCKWAVE_MS: 500,
  SHOCKWAVE_RING_SPREAD_PX: 3,
  AREA_SHOCKWAVE_RADIUS_TILES: 1.5,
  GRAVE_TRAP_SHOCKWAVE_MS: 500,
  GRAVE_TRAP_STUN_DELAY_MS: 200,
  /** Duration of the tile flash burst at the Emberling explosion center (ms) */
  EXPLOSION_TILE_FLASH_MS: 600,
  /** Duration of the lava-flash VFX played when a leashed unit defects to the enemy (ms) */
  DEFECT_VFX_DURATION_MS: 600,
  /** Duration of the leash burst VFX shown before a demon defects — leash line is visible during this window (ms) */
  LEASH_BURST_VFX_DURATION_MS: 900,
  /** Duration of the Brandmark unit-to-demon transformation. */
  BRANDMARK_TRANSFORM_MS: 600,
  /** Readable camera pause after a defection or Brandmark transformation. */
  TRANSFORMATION_READABLE_PAUSE_MS: 350,
  /** Duration of the fall/sink animation played after the skull phase of a slide-kill (ms) */
  SLIDE_KILL_FALL_DURATION_MS: 400,
  /** Duration of the expanding cleave slash ring VFX (ms) */
  CLEAVE_VFX_DURATION_MS: 350,
  /** Duration of the green slime burst on Infested unit death (ms). */
  INFESTED_DEATH_BURST_MS: 650,
  /**
   * Radius of the cleave ring VFX in tile-widths, measured from the attacker centre.
   * Used by CleaveVfxLayer in GridRenderer.tsx to scale the ring element.
   * Increase to make the ring reach further; 1.25 covers the immediate 8 neighbours.
   */
  CLEAVE_VFX_RADIUS_TILES: 1.25,
  /** Time for the pierce projectile to travel one tile width (ms) */
  PIERCE_VFX_MS_PER_TILE: 160,
  /** Duration of the BURROW_DUST tile VFX shown for tunnel dig-in / emerge (ms) */
  BURROW_DUST_MS: 500,
  /** Delay before applying TUNNEL_DIG_IN state so dust covers the sprite swap (ms) */
  BURROW_DIG_IN_COVER_DELAY_MS: 120,
  /** Delay before applying TUNNEL_EMERGE state so dust covers the sprite swap (ms) */
  BURROW_EMERGE_COVER_DELAY_MS: 120,
  /** Delay after TUNNEL_EMERGE state is applied before firing the cleave rings on damaged adjacent tiles (ms) */
  BURROW_EMERGE_AOE_DELAY_MS: 120,
  /** Duration of the fire-spit line VFX min/max. Distance-scaled like a projectile. */
  FIRE_SPIT_MIN_MS: 300,
  FIRE_SPIT_MAX_MS: 450,
  /** Duration of the lava shield burst shown when a stun is blocked (ms) */
  STUN_BLOCKED_SHIELD_MS: 600,
  /** Duration of the cracked-shield VFX shown when PUNCTURE bypasses defense (ms) */
  DEFENSE_IGNORED_MS: 500,
  /** Duration of one Crystal Lightning bolt in an enemy volley. */
  CRYSTAL_LIGHTNING_BOLT_MS: 260,
  /** Duration of one quick Crystal Chamber chain bolt. */
  CRYSTAL_LIGHTNING_LINK_MS: 180,
  /** Short pause after Crystal Lightning volleys and links. */
  CRYSTAL_LIGHTNING_POST_MS: 70,
  /** Duration of the mage spell-cast line from caster to target tile (ms) */
  SPELL_CAST_MS: 650,
  /** Duration of the Concentration charge received at end of turn. */
  CONCENTRATION_CHARGE_VFX_MS: 700,
  /** Delayed cast-line thickness multiplier for a spell paid by Concentration. */
  CONCENTRATION_CAST_LINE_WIDTH: 11,
  /** Delay before the second segment of an Amplification cast line begins. */
  AMPLIFICATION_LINE_DELAY_MS: 180,
  /** Duration of the caster's path-colored wind-up pulse (ms) */
  SPELL_CASTER_PULSE_MS: 500,
  /** Duration of the mage spell impact ring on the target tile (ms) */
  SPELL_IMPACT_MS: 650,
  /** Duration of the stun-applied burst (ms) — reuses SPELL_IMPACT plumbing */
  STUN_APPLIED_BURST_MS: 500,
  /** Duration of the burning-terrain damage flame cue (ms) */
  BURNING_DAMAGE_VFX_MS: 400,
  /** Duration of the idle-heal pulse VFX (ms) */
  HEAL_VFX_MS: 450,
  /** Duration of the corruption-applied dark-purple pulse (ms) */
  CORRUPTION_APPLIED_VFX_MS: 500,
  /** Duration of the canceled corruption pulse on terrain that rejects CORRUPTED. */
  CORRUPTION_FIZZLE_VFX_MS: 450,
  /** Duration of the expanding corrupted-mud death burst (ms) */
  QORK_DEATH_BURST_MS: 700,
  /** Duration of the portal entrance/exit pop (ms) */
  PORTAL_VFX_MS: 500,
  /** Duration of the unit-spawn pop (ms) */
  SPAWN_VFX_MS: 450,
  /** Duration of the building-capture wash (ms) */
  CAPTURE_VFX_MS: 500,
  /** Duration of flame fly-to-HUD travel (ms) */
  FLY_TO_HUD_DURATION_MS: 700,
  /** Perpendicular control-point offset as a fraction of source-target distance */
  FLY_TO_HUD_CURVE_OFFSET_RATIO: 0.25,
  /** Duration of ember-HUD pulse on flight arrival (ms) */
  FLY_TO_HUD_TARGET_PULSE_MS: 350,
  /** Duration of the strong ember-HUD flash on flight arrival (ms) */
  EMBER_HUD_FLASH_MS: 500,
  /** Grace period added to FLY_TO_HUD_DURATION_MS before the safety-net offset clear fires (ms) */
  EMBER_HUD_OFFSET_GRACE_MS: 400,
  /** Duration of the invalid-action red edge pulse (ms) — kept very short */
  INVALID_ACTION_VFX_MS: 250,
  /** Duration of temporary legal-Taunt-target guidance (ms). */
  TAUNT_GUIDANCE_MS: 2500,
  /** Pulse cycle of the persistent blocked-Taunt target frame (ms). */
  TAUNT_BLOCKED_PULSE_MS: 1200,
  /** Duration of the pierce connection line (ms) */
  PIERCE_LINE_MS: 320,
  /** Duration of protective-layer absorb, break and recharge effects (ms); also the cleanup timer. */
  PROTECTIVE_LAYER_FX_DURATION_MS: 700,
  /** Per-index delay when several Mages recharge their Arcane Shield in the same tick (ms) */
  ARCANE_SHIELD_WAVE_STAGGER_MS: 120,
  /** Number of shards in a protective-layer break burst */
  PROTECTIVE_LAYER_SHARD_COUNT: 6,
  /** Duration of the tech tree overlay entrance (ms). */
  TECH_TREE_ENTER_MS: 240,
  /** Duration of the tech tree overlay exit (ms). */
  TECH_TREE_EXIT_MS: 180,
  /** Extra wait before the tech tree exit fallback closes the overlay (ms). */
  TECH_TREE_EXIT_FALLBACK_SLACK_MS: 80,
  /** Duration of the tech tree tab indicator slide (ms). */
  TECH_TREE_TAB_SLIDE_MS: 260,
  /** Media query used to detect reduced-motion preferences. */
  REDUCED_MOTION_MEDIA_QUERY: '(prefers-reduced-motion: reduce)',
} as const;
