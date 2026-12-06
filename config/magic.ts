/**
 * Mage system parameters and spell definitions.
 */

import { MagicPath, SpellId, UnitType } from '../src/types';


export const MAGE = {
  GRAVE_ZONE_RADIUS: 1,
  EMBER_ROT_DAMAGE_PER_TURN: 10,
  GRAVE_BLESSING_HEAL_PER_TURN: 10,
  /** Edge-circle radius around the target tile marked by Grave Mark. */
  GRAVE_MARK_RADIUS: 1,
  /** Maximum HP multiplier applied by Blood Frenzy. */
  BLOOD_FRENZY_MAX_HP_MULTIPLIER: 0.5,
  /** Structural tile adjacency used by Grave Trap's blast radius. */
  GRAVE_TRAP_ADJACENCY_RANGE: 1,
  /** Minimum HP retained by a target after Rupture. */
  RUPTURE_MINIMUM_REMAINING_HP: 1,
  /** Pool size of the Arcane Shield granted to every player Mage by Arcane Studies. */
  ARCANE_SHIELD_MAX_HP: 20,
  /** Arcane Shield regained at the start of the player turn while a Crystal Chamber resonates. */
  ARCANE_SHIELD_REGEN: 10,
  /** Separate temporary HP pool granted by Stone Skin. */
  STONE_SKIN_HP: 50,
  /** Attack power used for each Crystal Lightning hit. */
  CRYSTAL_LIGHTNING_ATTACK_POWER: 20,
  // ── Mage unit ────────────────────────────────────────────────────────
  UPKEEP_IRON: 1,
  UPKEEP_WOOD: 1,
  /** Default number of spells a Mage can cast each turn */
  SPELLS_PER_TURN: 1,
  /** Maximum number of Concentration charges stored by a Mage. */
  CONCENTRATION_MAX_CHARGES: 1,
  /** Hard cap on the number of spells a Mage may cast in one turn. */
  MAX_CASTS_PER_TURN: 3,
  /** Default spell range (edge-circle range) before SPELL_REACH is researched */
  SPELL_RANGE_BASE: 2,
  /** Range bonus granted by the SPELL_REACH tech */
  SPELL_RANGE_BONUS: 1,

  // ── Ember Demon spell/leash parameters ──────────────────────────────
  /** Tile range within which a Mage must remain to keep its summoned demon LEASHED */
  EMBER_DEMON_LEASH_RANGE: 2,
  /** Crystals granted to the player when a hostile EMBER_DEMON is killed by the player */
  EMBER_DEMON_KILL_CRYSTAL_REWARD: 1,

  // ── Spell parameters ─────────────────────────────────────────────────
  /** HP lost by a BRANDMARKED unit at the end of every player turn */
  BRANDMARK_HP_LOSS_PER_TURN: 10,
  /** HP lost by an INFESTED unit at the end of its faction's turn. */
  INFESTED_HP_LOSS_PER_TURN: 10,
  /** Defense-ignoring damage dealt to adjacent units when an INFESTED unit dies. */
  INFESTED_DEATH_BURST_DAMAGE: 0,
  /** Flat ATK bonus while the BRANDMARKED tag is on a unit */
  BRANDMARK_ATTACK_BONUS: 20,
  /** Max HP multiplier applied when a unit is branded (e.g. 2 = double max HP) */
  BRANDMARK_HP_MULTIPLIER: 2,
  /** Number of turns a unit is stunned after stepping on a GRAVE_TRAP (this turn + next) */
  GRAVE_TRAP_STUN_TURNS: 2,
  /** Percentage of the sacrificed unit's CURRENT HP dealt to each adjacent enemy by Explode */
  EXPLODE_DAMAGE_PERCENT: 50,
  /** Player-turn count through which Death's Door protects a unit. */
  DEATHS_DOOR_DURATION_TURNS: 1,
  /** Share of the unit type's base ATK added while Deathless. */
  DEATHS_DOOR_ATTACK_BONUS_PERCENT: 50,
  /** Minimum HP retained by a Deathless unit when damage would kill it. */
  DEATHLESS_MINIMUM_HP: 1,

  // ── Crystal Tower reward ─────────────────────────────────────────────
  /** Crystals granted when an enemy unit is killed by a CRYSTAL_TOWER */
  CRYSTAL_TOWER_KILL_CRYSTAL_REWARD: 1,

  // ── Crystal Tower ↔ Crystal Chamber synergy ─────────────────────────
  /** Attack bonus added to a Crystal Tower per player-owned Crystal Chamber within connection range */
  CRYSTAL_TOWER_CHAMBER_ATTACK_BONUS: 10,
  /** Max tile distance (edge-to-edge circle) at which a Crystal Chamber counts as connected to a tower.
   *  Defaults to 2 (equal to the tower's attackRange) so existing behaviour is unchanged. */
  CRYSTAL_TOWER_CHAMBER_CONNECT_RANGE: 2,

  // ── GRAVE_HARVEST tech parameters ────────────────────────────────────
  /** Per-turn percent chance for each player-owned GRAVESTONE to grant 1 crystal */
  GRAVE_HARVEST_CRYSTAL_CHANCE: 25,

  // ── Rupture spell parameters (SP-16) ─────────────────────────────────
  /** Fraction of the target's current HP dealt as damage by the Rupture spell */
  RUPTURE_PERCENT: 0.5,
  /** Crystal cost to cast the Rupture spell */
  RUPTURE_CRYSTAL_COST: 1,

  // ── General spell cost ────────────────────────────────────────────────
  /** Crystals consumed per spell cast (applies to all Mage spells) */
  SPELL_CAST_CRYSTAL_COST: 1,
} as const;

/** Crystallize's fixed orthogonal cross, an intentional exception to edge-circle range. */
export const CRYSTALLINE_OFFSETS = [
  [0, 0],
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;

export const MAGE_UNIT_TYPES: readonly UnitType[] = [
  UnitType.CRYSTAL_MAGE,
  UnitType.NECROMANCER,
  UnitType.EMBER_CULTIST,
];

export const MAGE_PATH_BY_UNIT_TYPE: Partial<Record<UnitType, MagicPath>> = {
  [UnitType.CRYSTAL_MAGE]: MagicPath.CRYSTAL,
  [UnitType.NECROMANCER]: MagicPath.NECRO,
  [UnitType.EMBER_CULTIST]: MagicPath.EMBER,
};

export interface SpellDefinition {
  id: SpellId;
  emoji: string;
  casters: readonly UnitType[];
  textParams?: { [name: string]: number };
}

export const SPELL_DEFINITIONS: Record<SpellId, SpellDefinition> = {
  [SpellId.AMPLIFICATION]: {
    id: SpellId.AMPLIFICATION,
    emoji: '📡',
    casters: MAGE_UNIT_TYPES,
  },
  [SpellId.BLOOD_RUSH]: {
    id: SpellId.BLOOD_RUSH,
    emoji: '🫀',
    casters: [UnitType.EMBER_CULTIST],
    textParams: {},
  },
  [SpellId.BLOOD_FRENZY]: {
    id: SpellId.BLOOD_FRENZY,
    emoji: '💢',
    casters: [UnitType.EMBER_CULTIST],
    textParams: { maxHpMultiplier: MAGE.BLOOD_FRENZY_MAX_HP_MULTIPLIER },
  },
  [SpellId.TRANSPOSE]: {
    id: SpellId.TRANSPOSE,
    emoji: '🔄',
    casters: MAGE_UNIT_TYPES,
  },
  [SpellId.EMBERBIND]: {
    id: SpellId.EMBERBIND,
    emoji: '🔥',
    casters: [UnitType.EMBER_CULTIST],
  },
  [SpellId.BRANDMARK_HEAL]: {
    id: SpellId.BRANDMARK_HEAL,
    emoji: '🩸',
    casters: [UnitType.EMBER_CULTIST],
  
    textParams: { hpMultiplier: MAGE.BRANDMARK_HP_MULTIPLIER, attackBonus: MAGE.BRANDMARK_ATTACK_BONUS, hpLoss: MAGE.BRANDMARK_HP_LOSS_PER_TURN },
  },
  [SpellId.RAISE_SKELETON]: {
    id: SpellId.RAISE_SKELETON,
    emoji: '💀',
    casters: [UnitType.NECROMANCER],
  },
  [SpellId.SUMMON_GHOUL]: {
    id: SpellId.SUMMON_GHOUL,
    emoji: '🧟',
    casters: [UnitType.NECROMANCER],
  },
  [SpellId.LAVA_MOLD]: {
    id: SpellId.LAVA_MOLD,
    emoji: '🦠',
    casters: [UnitType.EMBER_CULTIST],
    textParams: { damage: MAGE.INFESTED_HP_LOSS_PER_TURN },
  },
  [SpellId.GRAVE_MARK]: {
    id: SpellId.GRAVE_MARK,
    emoji: '🪦',
    casters: [UnitType.NECROMANCER],
    textParams: { radius: MAGE.GRAVE_MARK_RADIUS },
  },
  [SpellId.EMBER_ROT]: {
    id: SpellId.EMBER_ROT,
    emoji: '🍄',
    casters: [UnitType.NECROMANCER],
    textParams: { damage: MAGE.EMBER_ROT_DAMAGE_PER_TURN, radius: MAGE.GRAVE_ZONE_RADIUS },
  },
  [SpellId.GRAVE_BLESSING]: {
    id: SpellId.GRAVE_BLESSING,
    emoji: '🕯️',
    casters: [UnitType.NECROMANCER],
    textParams: { heal: MAGE.GRAVE_BLESSING_HEAL_PER_TURN, radius: MAGE.GRAVE_ZONE_RADIUS },
  },
  [SpellId.DEATHS_DOOR]: {
    id: SpellId.DEATHS_DOOR,
    emoji: '⏳',
    casters: [UnitType.NECROMANCER],
    textParams: { attackBonusPercent: MAGE.DEATHS_DOOR_ATTACK_BONUS_PERCENT },
  },
  [SpellId.EMBALM]: {
    id: SpellId.EMBALM,
    emoji: '⚰️',
    casters: [UnitType.NECROMANCER],
  },
  [SpellId.FROSTCRAFT]: {
    id: SpellId.FROSTCRAFT,
    emoji: '❄️',
    casters: MAGE_UNIT_TYPES,
  },
  [SpellId.CRYSTALLIZE]: {
    id: SpellId.CRYSTALLIZE,
    emoji: '🔷',
    casters: [UnitType.CRYSTAL_MAGE],
    textParams: {},
  },
  [SpellId.GRAVE_TRAP]: {
    id: SpellId.GRAVE_TRAP,
    emoji: '☠️',
    casters: [UnitType.NECROMANCER],
  
    textParams: { stunTurns: MAGE.GRAVE_TRAP_STUN_TURNS, adjacencyRange: MAGE.GRAVE_TRAP_ADJACENCY_RANGE },
  },
  [SpellId.EXPLODE]: {
    id: SpellId.EXPLODE,
    emoji: '💥',
    casters: [UnitType.EMBER_CULTIST],
  
    textParams: { damagePercent: MAGE.EXPLODE_DAMAGE_PERCENT },
  },
  [SpellId.CRYSTAL_TOWER]: {
    id: SpellId.CRYSTAL_TOWER,
    emoji: '💎',
    casters: [UnitType.CRYSTAL_MAGE],
  
    textParams: { crystalReward: MAGE.CRYSTAL_TOWER_KILL_CRYSTAL_REWARD },
  },
  [SpellId.CRYSTAL_CAVE]: {
    id: SpellId.CRYSTAL_CAVE,
    emoji: '🕳️',
    casters: [UnitType.CRYSTAL_MAGE],
  
    textParams: {  },
  },
  [SpellId.RUPTURE]: {
    id: SpellId.RUPTURE,
    emoji: '💢',
    casters: MAGE_UNIT_TYPES,
  
    textParams: { damagePercent: Math.round(MAGE.RUPTURE_PERCENT * 100), minimumHp: MAGE.RUPTURE_MINIMUM_REMAINING_HP, crystalCost: MAGE.RUPTURE_CRYSTAL_COST },
  },
  [SpellId.TAUNT]: {
    id: SpellId.TAUNT,
    emoji: '🎯',
    casters: [UnitType.CRYSTAL_MAGE],
  },
  [SpellId.STONE_SKIN]: {
    id: SpellId.STONE_SKIN,
    emoji: '🪨',
    casters: [UnitType.CRYSTAL_MAGE],
    textParams: { stoneHp: MAGE.STONE_SKIN_HP },
  },
  [SpellId.CRYSTAL_LIGHTNING]: {
    id: SpellId.CRYSTAL_LIGHTNING,
    emoji: '⚡',
    casters: [UnitType.CRYSTAL_MAGE],
    textParams: { attackPower: MAGE.CRYSTAL_LIGHTNING_ATTACK_POWER },
  },
  [SpellId.PORTAL]: {
    id: SpellId.PORTAL,
    emoji: '🌀',
    casters: [UnitType.CRYSTAL_MAGE],
  },
  [SpellId.CORRUPTED_QORK]: {
    id: SpellId.CORRUPTED_QORK,
    emoji: '🐗',
    casters: [UnitType.EMBER_CULTIST],
  },
};
