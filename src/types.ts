/**
 * Core TypeScript types and interfaces for Volcanae.
 * No logic, only type definitions.
 */

// ============================================================================
// ENUMS (using const objects + union types for erasableSyntaxOnly compatibility)
// ============================================================================

/** Faction representing player or enemy ownership */
export const Faction = {
  PLAYER: 'PLAYER',
  ENEMY: 'ENEMY',
} as const;
export type Faction = (typeof Faction)[keyof typeof Faction];

/** Unit types for both player and enemy factions */
export const UnitType = {
  // Player units
  SPEARMAN: 'SPEARMAN',
  SWORDSMAN: 'SWORDSMAN',
  ARCHER: 'ARCHER',
  RIDER: 'RIDER',
  SIEGE: 'SIEGE',
  SCOUT: 'SCOUT',
  GUARD: 'GUARD',
  /** Crystal-path magical caster, recruited from active Crystal Chambers */
  CRYSTAL_MAGE: 'CRYSTAL_MAGE',
  /** Necromancy-path magical caster, recruited from active Crystal Chambers */
  NECROMANCER: 'NECROMANCER',
  /** Ember-path magical caster, recruited from active Crystal Chambers */
  EMBER_CULTIST: 'EMBER_CULTIST',
  /** Strong demonic unit; can be summoned by player or spawned hostile */
  EMBER_DEMON: 'EMBER_DEMON',
  /** Undead unit raised from a gravestone */
  SKELETON: 'SKELETON',
  /** Ranged creature summoned from a corrupted tile */
  CORRUPTED_QORK: 'CORRUPTED_QORK',
  /** Undead unit that gains levels by consuming Gravestones */
  GHOUL: 'GHOUL',
  /** Flying skeletal gargoyle raised from any Gravestone via the Deathmender specialist */
  GARGOYLE: 'GARGOYLE',
  /** Armor-piercing ranged attacker recruited from Archer Camp */
  CROSSBOWMAN: 'CROSSBOWMAN',
  // Enemy units
  LAVA_GRUNT: 'LAVA_GRUNT',
  LAVA_ARCHER: 'LAVA_ARCHER',
  LAVA_RIDER: 'LAVA_RIDER',
  LAVA_SIEGE: 'LAVA_SIEGE',
  REAPER: 'REAPER',
  LANCER: 'LANCER',
  BULLWARK: 'BULLWARK',
  KINDLER: 'KINDLER',
  GRIMBEAK: 'GRIMBEAK',
  RIFTWORM: 'RIFTWORM',
  RIFT_LORD: 'RIFT_LORD',
  EMBERLING: 'EMBERLING',
  CAVE_MONSTER: 'CAVE_MONSTER',
  /** Conjurer-summoned flying drake bound to the life of its Crystal Cave */
  CRYSTAL_DRAKE: 'CRYSTAL_DRAKE',
  /** Player-recruited mechanical crystal creature recruited from a resonating Crystal Chamber */
  CRYSTAL_KHYRON: 'CRYSTAL_KHYRON',
} as const;
export type UnitType = (typeof UnitType)[keyof typeof UnitType];

/** Building types available in the game */
export const BuildingType = {
  STRONGHOLD: 'STRONGHOLD',
  MINE: 'MINE',
  WOODCUTTER: 'WOODCUTTER',
  BARRACKS: 'BARRACKS',
  ARCHER_CAMP: 'ARCHER_CAMP',
  RIDER_CAMP: 'RIDER_CAMP',
  SIEGE_CAMP: 'SIEGE_CAMP',
  WATCHTOWER: 'WATCHTOWER',
  OUTPOST: 'OUTPOST',
  LAVALAIR: 'LAVALAIR',
  INFERNALSANCTUM: 'INFERNALSANCTUM',
  FARM: 'FARM',
  PATRICIANHOUSE: 'PATRICIANHOUSE',
  MAGMASPYR: 'MAGMASPYR',
  EMBERNEST: 'EMBERNEST',
  CRYSTAL_CHAMBER: 'CRYSTAL_CHAMBER',
  /** Grave left on the battlefield and used by Necromancer spells */
  GRAVESTONE: 'GRAVESTONE',
  /** A stun trap created from a gravestone via the Grave Trap spell */
  GRAVE_TRAP: 'GRAVE_TRAP',
  /** Combat building created by sacrificing a Mage via the Crystal Tower spell */
  CRYSTAL_TOWER: 'CRYSTAL_TOWER',
  /**
   * Conjurer building placed by the Crystal Cave spell on a mountain tile.
   * Hosts at most one Crystal Drake (limited by `unitLimit`). The drake's
   * existence is bound to this building — losing the cave (lava, capture,
   * destruction, conversion) immediately removes the bound drake via the
   * shared cleanup hook in buildingRemoval.ts.
   */
  CRYSTAL_CAVE: 'CRYSTAL_CAVE',
  /**
   * Economy building constructed on a FOREST tile as an alternative to the
   * Woodcutter. Grants a flat iron bonus per turn to every player-owned MINE
   * within CHARCOAL_KILN_RADIUS tiles. The bonus is additive: a mine receives
   * one bonus increment per active in-range kiln.
   * Unlocked by the CHARCOAL_KILN tech node (requires A_NOBLE_STEAD).
   */
  CHARCOAL_KILN: 'CHARCOAL_KILN',
  /**
   * Economy building constructed on a ruin. Each active Lumber Mill grants
   * additional wood to nearby player Woodcutters.
   */
  LUMBER_MILL: 'LUMBER_MILL',
  /**
   * Advanced mining building constructed on a MOUNTAIN tile as an alternative to
   * the standard Mine. Produces more iron per turn than a regular Mine.
   * Unlocked by the DEEP_MINING tech node (requires WALLED_SETTLEMENT).
   */
  DEEP_MINE: 'DEEP_MINE',
  /**
   * Neutral market placed at map-gen on a free PLAINS tile in the middle zones.
   * A player unit without SUMMONED or MECH standing on it may Trade once per turn (gated
   * like capture: must not have moved this turn). Offers one-shot resource swaps
   * and specialist acquisitions. Destroyed only by lava.
   */
  MARKET: 'MARKET',
  /**
   * Timber bridge built by a BRIDGE_BUILDER scout across a single canyon tile.
   * Placed on a CANYON tile; makes it crossable along the bridge's axis and
   * diagonally. Direction-locked: perpendicular orthogonal entry/exit is blocked
   * for voluntary movement. Faction-neutral, no combat stats. Destroyed by lava.
   */
  BRIDGE: 'BRIDGE',
  /**
   * Player trap building placed by a Scout (via the Trapsmith specialist).
   * A non-FLYING enemy entering it takes damage + stun, then it is consumed.
   * Modeled on GRAVE_TRAP.
   */
  SCOUT_TRAP: 'SCOUT_TRAP',
} as const;
export type BuildingType = (typeof BuildingType)[keyof typeof BuildingType];

/** Tile types for the game grid */
export const TileType = {
  EMPTY: 'EMPTY',
  PLAINS: 'PLAINS',
  FOREST: 'FOREST',
  MOUNTAIN: 'MOUNTAIN',
  CANYON: 'CANYON',
  WATER: 'WATER',
} as const;
export type TileType = (typeof TileType)[keyof typeof TileType];

/** Difficulty levels that scale enemy strength and lava speed */
export const Difficulty = {
  EASY: 'EASY',
  STANDARD: 'STANDARD',
  HARD: 'HARD',
} as const;
export type Difficulty = (typeof Difficulty)[keyof typeof Difficulty];

export const GraphicsQuality = { HIGH: 'HIGH', SAVER: 'SAVER', BASIC: 'BASIC' } as const;
export type GraphicsQuality = (typeof GraphicsQuality)[keyof typeof GraphicsQuality];
export const GridLineMode = { OFF: 'OFF', FINE: 'FINE', BOLD: 'BOLD' } as const;
export type GridLineMode = (typeof GridLineMode)[keyof typeof GridLineMode];

/** Game phases representing different states of the game loop */
export const GamePhase = {
  PLAYER_TURN: 'PLAYER_TURN',
  ENEMY_TURN: 'ENEMY_TURN',
  LAVA_PHASE: 'LAVA_PHASE',
  GAME_OVER: 'GAME_OVER',
  VICTORY: 'VICTORY',
} as const;
export type GamePhase = (typeof GamePhase)[keyof typeof GamePhase];

/** Resource types available in the game */
export const ResourceType = {
  IRON: 'IRON',
  WOOD: 'WOOD',
} as const;
export type ResourceType = (typeof ResourceType)[keyof typeof ResourceType];

/** Currency token usable in market offers (crystal is not a ResourceType). */
export type MarketCurrency = ResourceType | 'CRYSTAL';

/** Determines what happens to the tile when a building is destroyed */
export const DestroyBehavior = {
  /** Building is destroyed without leaving any replacement — tile reverts to plain terrain */
  NONE: 'NONE',
  /** Building sits on a resource tile — destroying it restores the terrain (no ruin) */
  RESOURCE: 'RESOURCE',
  /** Building sits on a ruin — destroying it leaves a regular ruin */
  RUIN: 'RUIN',
  /** Building sits on a stronghold ruin — destroying it leaves a stronghold ruin */
  STRONGHOLD_RUIN: 'STRONGHOLD_RUIN',
} as const;
export type DestroyBehavior = (typeof DestroyBehavior)[keyof typeof DestroyBehavior];

/** Tech node identifier — deliberately open so nodes are defined in config, not hardcoded */
export type TechId = string;

/** Separate roots displayed as independent technology trees. */
export const TechTreeId = {
  SECULAR: 'SECULAR',
  ARCANE: 'ARCANE',
} as const;
export type TechTreeId = (typeof TechTreeId)[keyof typeof TechTreeId];

/** Arcane specialization path introduced by an entry tech node. */
export const MagicPath = {
  CRYSTAL: 'CRYSTAL',
  NECRO: 'NECRO',
  EMBER: 'EMBER',
  ARCANE: 'ARCANE',
} as const;
export type MagicPath = (typeof MagicPath)[keyof typeof MagicPath];

/** Spell identifiers for the Mage spell system */
export const SpellId = {
  AMPLIFICATION: 'AMPLIFICATION',
  TRANSPOSE:      'TRANSPOSE',
  EMBERBIND:      'EMBERBIND',
  BRANDMARK_HEAL: 'BRANDMARK_HEAL',
  BLOOD_RUSH: 'BLOOD_RUSH',
  BLOOD_FRENZY: 'BLOOD_FRENZY',
  RAISE_SKELETON: 'RAISE_SKELETON',
  FROSTCRAFT:     'FROSTCRAFT',
  GRAVE_TRAP:     'GRAVE_TRAP',
  EXPLODE:        'EXPLODE',
  CRYSTAL_TOWER:  'CRYSTAL_TOWER',
  /** Crystal Cave — Conjurer spell that places a Crystal Cave on a mountain in range */
  CRYSTAL_CAVE:   'CRYSTAL_CAVE',
  /** Rupture — unlocked by the Sundered specialist; deals a percentage of the target's current HP */
  RUPTURE:        'RUPTURE',
  TAUNT:          'TAUNT',
  STONE_SKIN:     'STONE_SKIN',
  CRYSTAL_LIGHTNING: 'CRYSTAL_LIGHTNING',
  SUMMON_GHOUL: 'SUMMON_GHOUL',
  LAVA_MOLD: 'LAVA_MOLD',
  GRAVE_MARK: 'GRAVE_MARK',
  EMBER_ROT: 'EMBER_ROT',
  GRAVE_BLESSING: 'GRAVE_BLESSING',
  DEATHS_DOOR: 'DEATHS_DOOR',
  EMBALM: 'EMBALM',
  PORTAL: 'PORTAL',
  CORRUPTED_QORK: 'CORRUPTED_QORK',
  CRYSTALLIZE: 'CRYSTALLIZE',
} as const;
export type SpellId = (typeof SpellId)[keyof typeof SpellId];

/** Discriminator for tech-tree effect payloads */
export const TechEffectType = {
  UNLOCK_BUILDING:          'UNLOCK_BUILDING',
  UNLOCK_UNIT:              'UNLOCK_UNIT',
  GRANT_UNIT_TAG:           'GRANT_UNIT_TAG',
  REMOVE_UNIT_TAG:          'REMOVE_UNIT_TAG',
  UNIT_STAT_MOD:            'UNIT_STAT_MOD',
  UNIT_COST_MOD:            'UNIT_COST_MOD',
  BUILDING_PRODUCTION_MOD:  'BUILDING_PRODUCTION_MOD',
  FLAT_INCOME_MOD:          'FLAT_INCOME_MOD',
  FLAG:                     'FLAG',
  STRONGHOLD_CAP_MOD:       'STRONGHOLD_CAP_MOD',
  SPECIALIST_SLOT_MOD:      'SPECIALIST_SLOT_MOD',
  UNLOCK_SPELL:             'UNLOCK_SPELL',
} as const;
export type TechEffectType = (typeof TechEffectType)[keyof typeof TechEffectType];

/** Typed tech flags granted by the tech tree */
export const TechFlag = {
  TO_THE_FRONT:  'TO_THE_FRONT',
  HOLD_GROUND:   'HOLD_GROUND',
  GRAVE_HARVEST: 'GRAVE_HARVEST',
  /** Arcane Studies: every player Mage carries an Arcane Shield pool. */
  ARCANE_SHIELD: 'ARCANE_SHIELD',
  /** Arcane Studies: an idle Mage may store one additional spell cast. */
  CONCENTRATION: 'CONCENTRATION',
  /** Arcane Studies: resonating Crystal Chambers heal nearby player units. */
  CHAMBER_HEALING: 'CHAMBER_HEALING',
} as const;
export type TechFlag = (typeof TechFlag)[keyof typeof TechFlag];

/** Zone carried by a player Gravestone. */
export const GraveZone = {
  EMBER_ROT: 'EMBER_ROT',
  GRAVE_BLESSING: 'GRAVE_BLESSING',
} as const;
export type GraveZone = (typeof GraveZone)[keyof typeof GraveZone];

export interface GraveZoneCell {
  zone: GraveZone;
  sourceX: number;
  sourceY: number;
  order: number;
}

/** Statuses that can be applied to a tile. Mutually exclusive — a new status overwrites the previous one. */
export const TileStatus = {
  /**
   * Player units standing on a Corrupted tile lose tag bonuses: LANCE_CHARGE, RAGE, PUNCTURE,
   * PIN_DOWN, ASSASSIN, BLOODLUST, SPLASH, PIERCE, and PHALANX (both attack and defense bonuses).
   * Enemy units are unaffected by Corrupted tiles.
   */
  CORRUPTED: 'CORRUPTED',
  /** Enemy units standing here lose their combat tags. */
  CRYSTALLINE: 'CRYSTALLINE',
  FROZEN: 'FROZEN',
  BURNING: 'BURNING',
} as const;
export type TileStatus = (typeof TileStatus)[keyof typeof TileStatus];

/**
 * Terrain tags used for UI tile-info display (e.g., tooltip badges).
 * Values mirror TileStatus intentionally: the UI maps TileStatus → TerrainTag
 * so that rendering code stays decoupled from the game-state type.
 */
export const TerrainTag = {
  CORRUPTED: 'CORRUPTED',
  CRYSTALLINE: 'CRYSTALLINE',
  FROZEN: 'FROZEN',
  BURNING: 'BURNING',
} as const;
export type TerrainTag = (typeof TerrainTag)[keyof typeof TerrainTag];

/** Tags that can be applied to units */
export const UnitTag = {
  /** Mage spell reach is linked through this unit. */
  AMPLIFIED: 'AMPLIFIED',
  /** Unit has ranged attack capability */
  RANGED: 'RANGED',
  /** Unit cannot attack after moving (preparation required) */
  PREP: 'PREP',
  /** Unit can construct buildings AND initiate captures */
  BUILDANDCAPTURE: 'BUILDANDCAPTURE',
  /** Enemy unit can corrupt FOREST and MOUNTAIN terrain tiles — places an Embernest on forest and a Magmaspyr on mountain */
  CORRUPT: 'CORRUPT',
  /** Unit prioritizes moving toward lava to be destroyed (southward = increasing Y, toward the lava buffer at high Y) */
  SACRIFICIAL: 'SACRIFICIAL',
  /** Unit explodes when adjacent to enemies with no way forward (preemptive self-detonation), dealing area damage */
  EXPLOSIVE: 'EXPLOSIVE',
  /** Guard-like unit can sacrifice itself to construct a Watchtower */
  FIELDWORK: 'FIELDWORK',
  /** Scout deals bonus damage when attacking full-HP enemies and takes no counter-damage on the attack */
  ASSASSIN: 'ASSASSIN',
  /** Scout can heal adjacent friendly units */
  PATCHUP: 'PATCHUP',
  /** Unit grants defense to adjacent allies and gains attack per adjacent ally */
  PHALANX: 'PHALANX',
  /** Unit cannot initiate attacks but defends normally when attacked */
  PASSIVE: 'PASSIVE',
  // ── Deep tech tree tags ──────────────────────────────────────────────────────
  /** Rider gains attack bonus when attacking without having moved this turn */
  LANCE_CHARGE: 'LANCE_CHARGE',
  /** Upgraded knight rider with boosted HP and DEF */
  KNIGHT: 'KNIGHT',
  /** Rider may move before and after attacking */
  HIT_AND_RUN: 'HIT_AND_RUN',
  /** Rider with +1 MOV; loses BUILDANDCAPTURE */
  OUTRIDER: 'OUTRIDER',
  /** Archer does not suffer ranged counter-attacks */
  COVER: 'COVER',
  /** Archer with +1 MOV */
  SKIRMISHER: 'SKIRMISHER',
  /** Archer attacks inflict pinned status on the target */
  PIN_DOWN: 'PIN_DOWN',
  /** Archer hits permanently reduce target DEF */
  DISTRACTION: 'DISTRACTION',
  /** Siege unit fires instantly at enemy units that move into its attack range */
  PREVENTIVE_STRIKE: 'PREVENTIVE_STRIKE',
  /** Elite unit with increased max HP */
  ELITE: 'ELITE',
  // ── Specialist-granted tags ──────────────────────────────────────────────────
  /** Attack buildings (Watchtowers, Outposts) owned by the player gain +15 ATK and +1 range */
  FORTIFIED_GARRISON: 'FORTIFIED_GARRISON',
  /** Rider that kills an enemy can attack once more this turn at half attack with no retaliation */
  BLOODLUST: 'BLOODLUST',
  /** Siege unit deals 25% of dealt damage to all enemy units surrounding the target */
  SPLASH: 'SPLASH',
  /** Spearman unit can move and attack immediately after being recruited */
  READY: 'READY',
  // ── Mage system tags ────────────────────────────────────────────────────────
  /** Lava-faction unit. Immune to BURNING tile damage. Persists across faction changes (e.g., player-controlled Ember Demons retain LAVA). */
  LAVA: 'LAVA',
  /** Unit was summoned, not recruited; modifies several systems */
  SUMMONED: 'SUMMONED',
  /** Constructed unit; population-free, cannot be healed or trade, and leaves no Gravestone. */
  MECH: 'MECH',
  /** Unit carries the Brandmark Heal mark; loses HP each turn; cannot be healed by Patch Up; on death becomes a hostile Ember Demon */
  BRANDMARKED: 'BRANDMARKED',
  /** Mage has stored an additional spell cast through Concentration. */
  CONCENTRATED: 'CONCENTRATED',
  /** Summoned unit that defects to the enemy faction if its controller mage is out of leash range or dead */
  LEASHED: 'LEASHED',
  /** Leaves no body on death. Cannot become a Gravestone. */
  NO_GRAVESTONE: 'NO_GRAVESTONE',
  /** Unit leaves a Gravestone on death (granted by Necromancer tech tree). */
  LEAVES_GRAVESTONE: 'LEAVES_GRAVESTONE',
  /** Marked by Grave Mark; leaves a player Gravestone when it dies. */
  GRAVE_MARKED: 'GRAVE_MARKED',
  GRAVE_CONSUME: 'GRAVE_CONSUME',
  GRAVE_HEAL: 'GRAVE_HEAL',
  KILL_HEAL: 'KILL_HEAL',
  /** Protected from damaging HP loss until the configured expiry turn. */
  DEATHLESS: 'DEATHLESS',
  /** Permanently turned undead; loses Summoned restrictions and Build and Capture. */
  EMBALMED: 'EMBALMED',
  /** Takes no counter-damage when attacking. Not suppressed on Corrupted tiles. */
  NUMB: 'NUMB',
  // ── Combat modifier tags ──────
  /** On hit, deals AoE damage to enemy units adjacent to both attacker and defender. Ignores Phalanx defense. */
  CLEAVE: 'CLEAVE',
  /** On hit, deals 50% damage to the target and full damage to the unit/building directly behind the target. */
  PIERCE: 'PIERCE',
  /** Gains attack bonus per enemy adjacent to this unit, capped. */
  RAGE: 'RAGE',
  /** Immune to stun effects (e.g. PIN_DOWN). */
  ALERT: 'ALERT',
  /** Takes reduced damage from attacks by SUMMONED units. */
  IRONBLOOD: 'IRONBLOOD',
  /** Takes reduced damage from melee (attackRange === 1) attackers. */
  BLOCK: 'BLOCK',
  /** On hit, ignores defensive bonuses on the target and stuns targets with base DEF above a threshold. */
  PUNCTURE: 'PUNCTURE',
  /** After this unit attacks, its effective DEF is reduced until the start of its next turn. */
  RELOAD: 'RELOAD',
  /** On hit, sets the target's tile to BURNING status. */
  BURN: 'BURN',
  /** Can dig underground to bypass the frontline and emerge behind it (south of the frontline = higher Y), dealing AoE damage on emergence and corrupting the emergence tile. */
  TUNNEL: 'TUNNEL',
  /** Caster ability: creates portals behind the player frontline (south of the northernmost player unit = higher Y); enemy units stepping on the entrance teleport to the exit. */
  EMBER_PORTAL: 'EMBER_PORTAL',
  // ── Overcapacity penalty tags (player units only) ────────────────────────
  /** Unit is homeless: population used exceeds available capacity. -10 DEF; loses HP each turn. */
  HOMELESS: 'HOMELESS',
  /** Unit's training facility type is over capacity — the unit cannot receive regular training. -10 ATK. */
  UNTRAINED: 'UNTRAINED',
  // ── Movement tags ────────────────────────────────────────────────────────
  /**
   * Unit can fly: traverses CANYON and unfrozen WATER tiles ignoring the normal
   * terrain gates, and survives knockback over CANYON / WATER (it simply lands
   * on the destination tile). LAVA still kills FLYING units ("too hot"), and
   * FLYING units do not ice-slide across FROZEN tiles — they treat FROZEN as
   * solid ground because they are not standing on it.
   */
  FLYING: 'FLYING',
  // ── Tile-presence status tags (derived, not persisted) ───────────────────
  /** Unit is standing on a corrupted tile and its tag abilities are being suppressed. */
  CORRUPTED: 'CORRUPTED',
  /** Unit is standing on a crystalline tile and its tag abilities are being suppressed. */
  CRYSTALLINE: 'CRYSTALLINE',
  /** Scout that has researched the Bridgebuilder tech; can build a Bridge across a 1-tile canyon gap */
  BRIDGE_BUILDER: 'BRIDGE_BUILDER',
  // ── Specialist-scaffolded tags (SP-00) ──────────────────────────────────────
  /** On hit, pushes the target one tile away from the attacker; FLYING units are immune. */
  KNOCKBACK: 'KNOCKBACK',
  /** Unit was recruited near the lava front; gains CINDERBORN_ATTACK_BONUS ATK and immunity to BURNING tile damage. */
  CINDERBORN: 'CINDERBORN',
  /** When HP drops below BERSERK_HP_THRESHOLD_PCT%, unit gains BERSERK_ATTACK_PCT% bonus ATK. */
  BERSERK: 'BERSERK',
  /** Siege unit gains +SIEGE_BATTERY_ATK_PER_ADJACENT ATK for each adjacent friendly unit, up to SIEGE_BATTERY_CAP. */
  BATTERY: 'BATTERY',
  /** Crystal Khyron: tag granted while Crystal Chamber resonance is active. */
  RESONANCE: 'RESONANCE',
  /** Hostile units must target this unit when it is legally attackable. */
  TAUNT: 'TAUNT',
  /** Incoming damage is absorbed by a separate Stone HP pool before normal HP. */
  STONE_SKIN: 'STONE_SKIN',
  INFESTED: 'INFESTED',
  CORRUPTION_BOUND: 'CORRUPTION_BOUND',
} as const;
export type UnitTag = (typeof UnitTag)[keyof typeof UnitTag];

export const AbilityTag = {
  HOLD_GROUND: 'HOLD_GROUND',
  TO_THE_FRONT: 'TO_THE_FRONT',
  FIELD_CHIRURGEON: 'FIELD_CHIRURGEON',
  ARCANE_SHIELD: 'ARCANE_SHIELD',
  CONCENTRATION: 'CONCENTRATION',
  ARCHMAGE: 'ARCHMAGE',
  TRAPSMITH: 'TRAPSMITH',
  CINDER_WARDEN: 'CINDER_WARDEN',
  FARSIGHT_MARSHAL: 'FARSIGHT_MARSHAL',
  WALLBREAKER: 'WALLBREAKER',
} as const;
export type AbilityTag = (typeof AbilityTag)[keyof typeof AbilityTag];

// ============================================================================
// TECH TREE TYPES
// ============================================================================

/** A single stat modifier entry (used in TechEffect and TAG_STAT_EFFECTS) */
export interface StatModifier {
  stat: keyof UnitStats;
  mode: 'add' | 'percent';
  value: number;
}

/** A single effect granted when a tech node is unlocked */
export type TechEffect =
  | { type: 'UNLOCK_BUILDING';         buildingType: BuildingType }
  | { type: 'UNLOCK_UNIT';             unitType: UnitType }
  | { type: 'GRANT_UNIT_TAG';          unitType: UnitType; tag: UnitTag }
  | { type: 'REMOVE_UNIT_TAG';         unitType: UnitType; tag: UnitTag }
  | { type: 'UNIT_STAT_MOD';           unitType: UnitType; stat: keyof UnitStats; mode: 'add' | 'percent'; value: number }
  | { type: 'UNIT_COST_MOD';           unitType: UnitType; resource: 'iron' | 'wood'; amount: number }
  | { type: 'BUILDING_PRODUCTION_MOD'; buildingType: BuildingType; resource: ResourceType; chancePercent: number; amount: number }
  | { type: 'FLAT_INCOME_MOD';        resource: ResourceType; amount: number; requiresBuilding: BuildingType }
  | { type: 'FLAG';                    flag: TechFlag }
  | { type: 'STRONGHOLD_CAP_MOD';      capType: 'farmer' | 'noble'; amount: number }
  | { type: 'SPECIALIST_SLOT_MOD';     value: number }
  | { type: 'UNLOCK_SPELL';            spellId: SpellId };

/** Static definition of a tech-tree node (lives in gameConfig) */
export interface TechNodeDefinition {
  id: TechId;
  requires: TechId[];
  /** Set on root nodes (requires: []) only. */
  tree?: TechTreeId;
  /** Crystal cost to unlock this node. Defaults to 1 if omitted. */
  cost?: number;
  effects: TechEffect[];
  textParams?: { [name: string]: number };
}

/** Runtime state for a single tech node */
export interface TechNodeState {
  id: TechId;
  unlocked: boolean;
}

// ============================================================================
// INTERFACES
// ============================================================================

/** Position on the game grid */
export interface Position {
  x: number;
  y: number;
}

/** Stats for a unit */
export interface UnitStats {
  maxHp: number;
  currentHp: number;
  attack: number;
  defense: number;
  moveRange: number;
  discoverRadius: number;
  triggerRange: number;
  movementActions: number;
  attackRange: number;
}

/** A unit in the game */
export type RecruitmentAction = 'move' | 'attack' | 'capture' | 'construct' | 'cast' | 'trade';

export interface Unit {
  id: string;
  type: UnitType;
  faction: Faction;
  position: Position;
  stats: UnitStats;
  tags: UnitTag[];
  /** End-of-turn expiry for DEATHLESS protection. */
  deathlessUntilTurn?: number;
  /** Mage that applied GRAVE_MARKED. Presentation only. */
  graveMarkedByUnitId?: string | null;
  hasMovedThisTurn: boolean;
  hasAttackedThisTurn: boolean;
  hasConstructedThisTurn: boolean;
  hasDestroyedThisTurn: boolean;
  hasCapturedThisTurn: boolean;
  /** True after this unit has completed a trade (resource buy or specialist acquisition) this turn. */
  hasTradedThisTurn: boolean;
  /** True after a Ghoul consumes a Gravestone this turn. */
  hasConsumedGravestoneThisTurn?: boolean;
  /** True after a HIT_AND_RUN unit has used its post-attack move this turn. */
  hasUsedPostAttackMoveThisTurn: boolean;
  /**
   * True after this siege unit has fired a PREVENTIVE_STRIKE reaction shot during the
   * current enemy turn.  Reset at the start of each enemy turn so that each siege unit
   * may fire at most once per enemy turn regardless of how many enemies enter its range.
   */
  preventiveStrikeFiredThisTurn?: boolean;
  /** True when a BLOODLUST rider has killed an enemy this turn and can attack once more at half power. */
  bloodlustAttackAvailable: boolean;
  xp: number;
  level: number;
  /** Turn number during which the unit is stunned (cannot move or attack). 0 = not stunned. */
  pinnedUntilTurn: number;
  /**
   * Accumulated DEF reduction from DISTRACTION archer hits.
   * Stored for display purposes only — the reduction is already applied to stats.defense.
   */
  distractionDefPenalty: number;
  /** Turn number during which this unit last moved. 0 = never moved (or pre-dates this field). */
  lastMovedTurn: number;
  /** Turn number of the unit's most recent real attack. */
  lastAttackTurn?: number;
  /**
   * The direction of the unit's last move action as a normalised (dx, dy) vector.
   * `null` / `undefined` means the unit has not moved this turn (or was placed without a move).
   * Used by the FROZEN-tile slippery mechanic to determine slide direction.
   */
  lastMovementDirection?: { dx: number; dy: number } | null;
  /**
   * Set on player-summoned EMBER_DEMON; the id of the Mage that controls it via leash.
   * `null` or `undefined` means no controller. Cleared on defection.
   */
  controllerMageId?: string | null;
  /** Amplification link: Mage ID whose spell range is relayed through this unit. */
  amplifierMageId?: string;
  /** Original Mage who started an Infested infection chain. */
  infestedByMageId?: string | null;
  /** Prevents deferred death/transform resolution from replaying an Infested burst. */
  infestedDeathEffectResolved?: boolean;
  /** Set on Mage units; number of spells cast this turn. Reset each turn. */
  spellsCastThisTurn?: number;
  /** Stored Concentration spell charge. */
  concentrationCharges?: number;
  /** Current-turn casts paid from Concentration charges. */
  concentrationCastsThisTurn?: number;
  /** Current-turn cast exception granted when Blood Rush restores casting after movement. */
  bloodRushCastReadyTurn?: number;
  /**
   * The turn number on which this unit was recruited/spawned.
   * 0 means it was not recruited this turn (or predates the field).
   * Used to apply the exhausted visual filter to freshly recruited units.
   */
  recruitedOnTurn?: number;
  recruitmentActionGrants?: { turn: number; actions: RecruitmentAction[] };
  /** Crystal Khyron: true while its RESONANCE tag is active (set by a resonance trigger). */
  resonanceActive?: boolean;
  /** Remaining temporary HP granted by Stone Skin. */
  stoneSkinHp?: number;
  /** Remaining Arcane Shield pool (player Mages with the ARCANE_SHIELD tech flag). Absorbs before Stone Skin and HP. */
  arcaneShieldHp?: number;
  /**
   * Latches true the first time this BERSERK unit's HP ratio drops below the
   * activation threshold. Once true, it remains true for the unit's lifetime.
   */
  berserkActivated?: boolean;

  /** Current tunnel state for units with TUNNEL tag. */
  tunnelState?: 'IDLE' | 'DIGGING_IN' | 'UNDERGROUND' | 'EMERGING' | null;
  /** Tile where the unit dug in (used for visualization of the hole). */
  tunnelStartPosition?: Position | null;
  /** Tile where the unit will emerge. */
  tunnelPlannedEmergence?: Position | null;
  /** Turns the unit has spent underground (counts toward TUNNEL_MAX_RETRY_TURNS). */
  tunnelTurnsUnderground?: number;
  /** Turn number until which this unit cannot dig in again. */
  tunnelCooldownUntil?: number;

  /**
   * Set on a Crystal Drake (or any unit summoned/recruited from a building that
   * binds its life to that building). The drake is removed via the shared
   * `cleanupRoostedUnits` helper whenever the building with this id is removed
   * from `state.buildings` — by lava, capture, conversion, combat, or any
   * spell. Null/undefined means the unit's life is not bound to a building.
   */
  roostBuildingId?: string | null;

  /**
   * Transient: transferable tags snapshotted from the first enemy killed by a
   * resonating Crystal Khyron during the current action. Converted to earned
   * readiness once the action finishes. Never persists across actions.
   */
  pendingAssimilationTags?: UnitTag[];
  /** Attack range captured when the pending victim had the RANGED tag. */
  pendingAssimilationAttackRange?: number;

  /** Union of all banked transferable tags awaiting manual level-up; an empty array is ready too. */
  earnedAssimilationTags?: UnitTag[];
  /** Number of banked level-ups represented by earnedAssimilationTags. */
  earnedAssimilationLevels?: number;
  /** Maximum attack range among banked RANGED victims. */
  earnedAssimilationAttackRange?: number;

  /** Permanent inherited traits, tracked separately from specialist-granted tags. */
  assimilatedTags?: UnitTag[];

 }

/** Defines a single stat boost applied when a unit reaches a new level */
export interface UnitLevelStatBoost {
  stat: keyof UnitStats;
  mode: 'add' | 'percent';
  value: number;
}

/** Defines the XP threshold and stat boosts for a specific level */
export interface UnitLevelDefinition {
  xpRequired: number;
  boosts: UnitLevelStatBoost[];
}

/** Effect that a specialist can apply */
export interface SpecialistEffect {
  type: string;
  params: Record<string, number | string>;
}

/** A specialist that can be assigned to buildings */
export interface Specialist {
  id: string;
  effects: SpecialistEffect[];
  assignedBuildingId: string | null;
  /** Iron cost per turn; default 0 */
  upkeepIron?: number;
  /** Wood cost per turn; default 0 */
  upkeepWood?: number;
  /** true when upkeep could not be paid; effects inactive while true */
  dormant?: boolean;
}

/** Combat stats for buildings that can attack (e.g. Watchtower, Magma Spyr) */
export interface BuildingCombatStats {
  attack: number;
  defense: number;
  attackRange: number;
  /** Maximum number of different targets the building can attack per turn (default: 1) */
  maxAttacksPerTurn?: number;
}

// ── Market offer types ────────────────────────────────────────────────────────

/** A currency amount used in a market offer. */
export interface MarketAmount { currency: MarketCurrency; amount: number; }

/** A one-shot resource offer: give X of A → gain Y of B. */
export interface MarketResourceOffer { give: MarketAmount; gain: MarketAmount; }

/** A building on the map */
export interface Building {
  id: string;
  type: BuildingType;
  faction: Faction | null;
  position: Position;
  hp: number;
  maxHp: number;
  specialistSlot: string | null;
  isDisabledForTurns: number;
  wasAttackedLastEnemyTurn: boolean;
  captureProgress: number;
  isBeingCapturedBy: string | null;
  discoverRadius: number;
  turnCapturedByPlayer: number | null;
  wasEnemyOwnedBeforeCapture: boolean;
  /** Combat stats for attacking buildings (null if building cannot attack) */
  combatStats: BuildingCombatStats | null;
  /** Whether this building has attacked this turn */
  hasAttackedThisTurn: boolean;
  /** Tags for attacking buildings (e.g. RANGED) */
  tags: UnitTag[];
  /** Whether capturing this building consumes the capturing unit */
  consumesUnitOnCapture: boolean;
  /** Current number of people in this house — only relevant for FARM, PATRICIANHOUSE, and STRONGHOLD (farmers) */
  populationCount: number;
  /** Maximum population for this house — only relevant for FARM and PATRICIANHOUSE */
  populationCap: number;
  /** Turns elapsed since last population growth — only for FARM, PATRICIANHOUSE, and STRONGHOLD */
  populationGrowthCounter: number;
  /** Number of nobles housed in this stronghold — only relevant for STRONGHOLD */
  strongholdNobles: number;
  /** Turns since last Emberling spawn — only for EMBERNEST */
  emberSpawnCounter: number;
  /** Queued unit type for next spawn — used by LAVALAIR/INFERNALSANCTUM dynamic recruitment */
  recruitmentQueue: UnitType | null;
  /** What happens to the tile when this building is destroyed */
  destroyBehavior: DestroyBehavior;
  /** Turns of resonance remaining (0 = not resonating). Used by CRYSTAL_CHAMBER and CRYSTAL_CAVE. */
  resonanceTurnsRemaining: number;
  /** Remaining cooldown turns before this building can spawn again. */
  spawnCooldownRemaining: number;
  /**
   * The turn number on which this building last recruited a unit.
   * 0 means it has never recruited. Used to enforce the 1-recruit-per-turn limit.
   */
  lastRecruitmentTurn: number;
  /**
   * Unit type stored in this Gravestone building.
   * Only set for GRAVESTONE buildings; undefined for all others.
   */
  gravesUnitType?: UnitType | null;
  /** Zone carried by this GRAVESTONE. */
  graveZone?: GraveZone | null;
  /** Order stamp of the zone. The highest stamp wins on overlapping tiles. */
  graveZoneOrder?: number;
  /**
   * For GRAVE_TRAP buildings: number of turns a triggering unit is stunned.
   * Defaults to ABILITIES.GRAVE_TRAP_STUN_TURNS at creation time.
   */
  trapStunTurns?: number;
  /**
   * The turn number on which a free restock was last used at this market.
   * Undefined means the free restock has never been used (immediately available).
   * Only set on MARKET buildings.
   */
  lastFreeRestockTurn?: number;
  /** Market resource offer slots — null entries are empty (bought; stay empty until a manual restock). Only set on MARKET buildings. */
  marketResourceSlots?: (MarketResourceOffer | null)[];
  /** Market specialist offer slots — null entries are empty or unavailable. Only set on MARKET buildings. */
  marketSpecialistSlots?: (string | null)[];
  /**
   * Whether this market's offer slots have been initialized.
   * False/undefined means offers have not been generated yet (e.g. market not discovered).
   * True means slots were initialized once; afterwards only manual restocks reroll them.
   */
  marketOffersInitialized?: boolean;
  /**
   * Orientation of a BRIDGE building. 'EW' = east–west span (sprite default, 0° rotation);
   * 'NS' = north–south span (90° rotation). Only set on BRIDGE buildings.
   */
  bridgeOrientation?: 'EW' | 'NS';
  /**
   * Damage dealt to a triggering enemy unit by a SCOUT_TRAP.
   * Defaults to ABILITIES.SCOUT_TRAP_DAMAGE at creation time.
   */
  trapDamage?: number;
  /**
   * When true, this Crystal Chamber is granting the resonance crystal bonus
   * (Echo Warden specialist, SP-12). Read by the resonance income system.
   */
  resonanceCrystalBonus?: boolean;
  /**
   * True after this building has fired a GARRISON_OVERWATCH reaction shot during the
   * current enemy turn.  Reset at the start of each enemy turn so that each
   * Watchtower/Outpost/Crystal Tower may fire at most once per enemy turn regardless
   * of how many enemies enter its attack range.
   */
  preventiveStrikeFiredThisTurn?: boolean;
}

/** A tile on the game grid */
export interface Tile {
  position: Position;
  isRevealed: boolean;
  buildingId: string | null;
  unitId: string | null;
  isLava: boolean;
  isLavaPreview: boolean;
  isRuin: boolean;
  isStrongholdRuin: boolean;
  terrainType: TileType;
  /** true on ~33% of Mountain tiles; set during map gen; cleared permanently on seal, explore, or despawn */
  hasCaveMonster?: boolean;
  /** Current tile status (CORRUPTED, FROZEN, BURNING). Mutually exclusive — a new status overwrites the previous one. */
  status?: TileStatus | null;
}

/** Resources available to the player */
export interface Resources {
  iron: number;
  wood: number;
}

/** Population cost a unit occupies while alive */
export interface UnitPopulationCost {
  farmers: number;
  nobles: number;
}

/** Statistics accumulated over the course of a game session */
export interface GameStats {
  /** Enemy units killed by the player */
  unitsKilled: number;
  /** Player units lost to enemies or lava */
  unitsLost: number;
  /** Total damage dealt by player units to enemies */
  damageDealt: number;
  /** Total damage received by player units from enemies */
  damageReceived: number;
  /** Player units recruited */
  unitsRecruited: number;
  /** Player buildings constructed */
  buildingsConstructed: number;
  /** Player buildings converted (replaced via conversion mechanic) */
  buildingsConverted: number;
  /** Tech nodes unlocked */
  techsUnlocked: number;
  /** Enemy buildings destroyed by the player */
  enemyBuildingsDestroyed: number;
  /** Enemy buildings captured by the player */
  enemyBuildingsCaptured: number;
  /** Player buildings destroyed or neutralised by the enemy */
  buildingsDestroyedByEnemy: number;
  /** Player buildings captured by the enemy */
  buildingsCapturedByEnemy: number;
  /** Player buildings (or ruins) consumed by lava */
  buildingsDestroyedByLava: number;
}

/** A live cave-monster encounter tied to a specific mountain tile */
export interface CaveEncounter {
  /** Unit id of the cave monster */
  monsterId: string;
  /** Tile id of the originating mountain */
  mountainTileId: string;
}

/**
 * An active portal pair created by a RIFT_LORD.
 * The entrance tile is placed adjacent to the caster; the exit is placed
 * behind the player's frontline (south of the northernmost player unit = higher Y).
 * Enemy units stepping on the entrance are
 * teleported to the exit (if free) or wait there until the exit clears.
 */
export interface Portal {
  id: string;
  /** Missing kind means the legacy Rift Lord portal behavior. */
  kind?: 'RIFT_LORD' | 'MAGE';
  /** ID of the hexcaster that created this portal pair */
  casterId: string;
  /** Tile position where allied units enter the portal */
  entrancePos: Position;
  /** Tile position where allied units exit the portal */
  exitPos: Position;
  /** Turn on which the portal pair was created (usable from this turn onward) */
  createdTurn: number;
  /**
   * The last enemy turn on which this pair is usable. Removed at the END of this turn.
   * Equals createdTurn + EMBER_PORTAL_LIFETIME_TURNS - 1.
   * Example: cast on turn 5 with LIFETIME = 2 → usable on turns 5 and 6, removed at end of turn 6.
   */
  lastUsableTurn: number;
  /**
   * ID of an enemy unit currently waiting on the entrance because the exit is occupied.
   * Null if no unit is waiting. Set by entrance-step or by post-cast displacement.
   * Cleared when the waiting unit teleports.
   */
  pendingTeleportUnitId: string | null;
}

export interface WaveThemeEntry {
  type: UnitType;
  percent: number;
}

export interface ActiveWaveTheme {
  entries: WaveThemeEntry[];
  isReadPlayer: boolean;
}

/** Per-turn breakdown of the enemy spawn budget, for the Dev Stats overlay only. */
export interface SpawnBudgetSnapshot {
  base: number;
  emberTerm: number;
  /** Distance in rows between the lava front and the player's frontmost stronghold (or frontline unit if no stronghold remains). */
  margin: number;
  contactActive: boolean;
  ddaRelief: number;
  budget: number;
  accumulatorBefore: number;
  spawnsNow: number;
  accumulatorAfter: number;
  /** Per eligible spawner: id, distance to nearest player unit, final weight, picked this turn. */
  spawnerWeights: Array<{ buildingId: string; distance: number; weight: number; picked: boolean }>;
}

/** Complete game state */
export interface GameState {
  turn: number;
  /** Monotonic source for Building.graveZoneOrder. */
  graveZoneCounter?: number;
  phase: GamePhase;
  grid: Tile[][];
  units: Record<string, Unit>;
  buildings: Record<string, Building>;
  specialists: Record<string, Specialist>;
  globalSpecialistStorage: string[];
  resources: Resources;
  lavaFrontRow: number;
  turnsUntilLavaAdvance: number;
  selectedUnitId: string | null;
  selectedBuildingId: string | null;
  selectedTilePos: Position | null;
  /** When non-null, the player is choosing a heal target on the map */
  pendingHealerId: string | null;
  ember: number;
  /**
   * Cumulative breakdown of where Ember Level increases have come from.
   * Used by the Ember Level info popup to show a source attribution.
   */
  emberLevelSources: {
    /** Total gained from turn-based natural progression */
    turns: number;
    /** Total gained from Emberling sacrifices to lava */
    emberlingSacrifices: number;
    /** Total gained from all other sources (stronghold captures, lava advance, etc.) */
    other: number;
  };
  zonesUnlocked: number[];
  techNodes: Record<TechId, TechNodeState>;
  techFlags: TechFlag[];
  arcaneCrystals: number;
  unlockedBuildings: BuildingType[];
  unlockedUnits: UnitType[];
  /** Spell ids unlocked via the tech tree (mutated by applyTechEffect on UNLOCK_SPELL). */
  unlockedSpells: SpellId[];
  /** Accumulated game statistics for the end-game screen */
  gameStats: GameStats;
  /** Hint IDs that have already fired in this savegame (kept as string[] to avoid a types -> config/hints import) */
  seenHints: string[];
  /** Number of enemy units that were spawned during the most recent enemy turn */
  enemyUnitsSpawnedLastTurn: number;
  /** Selected difficulty level that scales enemy stats and lava speed */
  difficulty: Difficulty;
  /**
   * Zone lockout state for the Sanctum Collapse feature.
   * Maps zone number (1–5) to the turn number on which the lockout expires.
   * An entry zoneLockoutUntilTurn[z] = T means: enemy units may not cross the
   * lower border of zone z until turn T (exclusive). Missing key = no lockout.
   * Only written when SANCTUM_COLLAPSE.ZONE_LOCKOUT_TURNS > 0.
   */
  zoneLockoutUntilTurn: Partial<Record<number, number>>;
  /**
   * Turn number on which the spawn freeze from Sanctum Collapse expires.
   * When state.turn < spawnFreezeUntilTurn, spawnEnemyUnits() is a no-op.
   * Value of 0 means no active freeze.
   */
  spawnFreezeUntilTurn: number;
  /** Fractional spawn budget carried between enemy turns (spawn budget system). */
  spawnAccumulator: number;
  /** Dev-stats snapshot of the last spawn budget evaluation; null before the first enemy turn. */
  lastSpawnBudget: SpawnBudgetSnapshot | null;
  /**
   * Legacy field retained for save-file compatibility. No longer written by
   * Sanctum Collapse (which now increments turnsUntilLavaAdvance directly).
   * Value is always 0 in new saves.
   */
  lavaFreezeUntilTurn: number;
  /**
   * Indicates what caused the game-over loss condition.
   * 'LAVA' — the last stronghold was consumed by lava.
   * 'ENEMY' — the last stronghold was destroyed by Volcael forces.
   * null — cause not yet determined or game not over.
   */
  gameOverCause: 'LAVA' | 'ENEMY' | null;
  /** Maximum number of hired specialists allowed; starts at 2 */
  specialistSlotCap: number;
  /** One entry per live cave monster on the map */
  activeCaveEncounters: CaveEncounter[];
  /**
   * Whether the FORTIFIED_GARRISON specialist effect is currently active.
   * When true, all player-owned Watchtowers and Outposts have their attack and
   * attack range boosted by the FORTIFIED_GARRISON constants.
   */
  fortifiedGarrisonActive: boolean;
  /**
   * When non-null, the player is choosing a spell target on the map
   * (analogous to `pendingHealerId`). Mutually exclusive with `pendingHealerId`.
   */
  pendingSpellCast: { mageId: string; spellId: SpellId } | null;
  /**
   * Transpose is a two-step spell: first click records the first unit here;
   * second click completes the swap. Cleared when the spell is confirmed or cancelled.
   */
  pendingTransposeFirstUnitId: string | null;
  /** First endpoint selected while casting the two-step Mage Portal spell. */
  pendingMagePortalFirstPos?: Position | null;
  /**
   * Units pending the two-stage Brandmark transform. Each entry is a player
   * unit whose HP has reached 0 but has not yet been replaced by an Ember Demon.
   * Entries are processed (unit removed, demon spawned) by finalizeBrandmarkTransforms
   * after the TRANSFORM_TO_DEMON animation completes.
   */
  pendingBrandmarkTransforms: Array<{ unitId: string; position: Position }>;
  /** When non-null, the player is choosing a bridge build target on the map */
  pendingBridgeBuilderId: string | null;
  /** When non-null, the player is choosing a trap placement target on the map (mutually exclusive with other pending modes) */
  pendingTrapSetterId: string | null;
  /**
   * All active portals created by RIFT_LORD units.
   * Keyed by portal ID. Portals are cleaned up at the start of each enemy turn
   * by cleanupPortals() in portalSystem.ts.
   */
  portals: Record<string, Portal>;
  activeWaveTheme: ActiveWaveTheme;
  readPlayerThemeCount: number;
  lastThemeSignature: string | null;
}
