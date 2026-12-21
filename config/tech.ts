/**
 * Tech tree crystal income constants, research cost function, and tech tree definitions.
 */

import { BuildingType, MagicPath, ResourceType, SpellId, TechFlag, TechTreeId, UnitTag, UnitType } from '../src/types';
import type { TechId, TechNodeDefinition } from '../src/types';
import { ABILITIES } from './abilities';
import { MAGE } from './magic';
import { RESOURCES } from './economy';
import { BUILDING_DEFINITIONS } from './buildings';
import { UNIT_DEFINITIONS } from './units';


export const TECH = {
  /** Number of crystals granted at game start (before first lava consumption) */
  CRYSTALS_ON_GAME_START: 2,
  /** Number of crystals granted each time a player building is consumed by lava */
  CRYSTALS_ON_LAVA_CONSUMPTION: 0,
  /** Number of crystals granted each time the player captures a new zone stronghold */
  CRYSTALS_ON_ZONE_STRONGHOLD: 0,
} as const;

export const CRYSTAL_LIGHTNING_RESEARCH_COST = 11;

/** Arcane research cost by depth below the root (index 0 is depth 1). */
export const ARCANE_RESEARCH_COST_BY_DEPTH = [2, 6, 11, 15] as const;

/**
 * Compute the actual crystal cost to research a tech node at the current ember level.
 * Actual cost = baseCost + ember.
 */
export function computeResearchCost(baseCost: number, ember: number): number {
  return baseCost + ember;
}


/**
 * Tech tree node definitions.
 * Add a new tech node by adding one entry to this array - no logic files
 * touched, no switch statements updated, no hardcoded references.
 *
 * Display text lives in src/i18n/locales/en.json. Numeric values are supplied
 * by textParams backed by named config constants.
 */
export const TECH_TREE: TechNodeDefinition[] = [
  // ── Secular tree root (auto-unlocked at game start) ────────────────────────
  {
    id: 'CONSCRIPTION',
    requires: [],
    tree: TechTreeId.SECULAR,
    effects: [
      { type: 'UNLOCK_BUILDING', buildingType: BuildingType.BARRACKS },
      { type: 'UNLOCK_BUILDING', buildingType: BuildingType.FARM },
      { type: 'UNLOCK_UNIT',     unitType: UnitType.SPEARMAN },
      { type: 'UNLOCK_UNIT',     unitType: UnitType.SCOUT },
      { type: 'UNLOCK_UNIT',     unitType: UnitType.GUARD },
    ],
  },

  // ── Branch 1: Nobility ──
  {
    id: 'A_NOBLE_STEAD',
    requires: ['CONSCRIPTION'],
    cost: 2,
    effects: [
      { type: 'UNLOCK_BUILDING', buildingType: BuildingType.PATRICIANHOUSE },
      { type: 'UNLOCK_BUILDING', buildingType: BuildingType.RIDER_CAMP },
      { type: 'UNLOCK_UNIT',     unitType: UnitType.RIDER },
    ],
  },
  {
    // Placed beside DEEP_VEINS - both require A_NOBLE_STEAD and both buff mines
    // with iron production, making them natural thematic siblings on the tree.
    id: 'CHARCOAL_KILN',
    requires: ['A_NOBLE_STEAD'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'UNLOCK_BUILDING', buildingType: BuildingType.CHARCOAL_KILN },
    ],
  
    textParams: { ironBonus: RESOURCES.CHARCOAL_KILN_IRON_BONUS },
  },

  // ── Branch 2: Ranged ──
  {
    id: 'FAR_REACH',
    requires: ['CONSCRIPTION'],
    cost: 2,
    effects: [
      { type: 'UNLOCK_BUILDING', buildingType: BuildingType.ARCHER_CAMP },
      { type: 'UNLOCK_UNIT',     unitType: UnitType.ARCHER },
    ],
  },
  {
    id: 'LUMBER_MILL',
    requires: ['FAR_REACH'],
    cost: 4,
    effects: [
      { type: 'UNLOCK_BUILDING', buildingType: BuildingType.LUMBER_MILL },
    ],
    textParams: {
      woodBonus: RESOURCES.LUMBER_MILL_WOOD_BONUS,
      radius: RESOURCES.LUMBER_MILL_RADIUS,
    },
  },
  {
    id: 'CROSSBOWMEN',
    requires: ['LUMBER_MILL'],
    cost: 2,
    effects: [
      { type: 'UNLOCK_UNIT', unitType: UnitType.CROSSBOWMAN },
    ],
  },
  {
    id: 'SIEGE_WORKS',
    requires: ['FAR_REACH'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'UNLOCK_BUILDING', buildingType: BuildingType.SIEGE_CAMP },
      { type: 'UNLOCK_UNIT',     unitType: UnitType.SIEGE },
    ],
  },
  //{
   // id: 'CLEAN_CUTS',
  //  requires: ['FAR_REACH'],
 //   cost: 4,
 //   effects: [
  //    { type: 'BUILDING_PRODUCTION_MOD', buildingType: BuildingType.WOODCUTTER, resource: ResourceType.WOOD, chancePercent: ABILITIES.CLEAN_CUTS_BONUS_CHANCE, amount: ABILITIES.CLEAN_CUTS_BONUS_AMOUNT },
  //  ],
  
 //   textParams: { chance: ABILITIES.CLEAN_CUTS_BONUS_CHANCE, amount: ABILITIES.CLEAN_CUTS_BONUS_AMOUNT },
 // },
  {
    id: 'TO_THE_FRONT',
    requires: ['HOLD_GROUND'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'FLAG', flag: TechFlag.TO_THE_FRONT },
    ],
  
    textParams: { distance: ABILITIES.TO_THE_FRONT_MIN_DISTANCE, moveBonus: ABILITIES.TO_THE_FRONT_MOVE_BONUS },
  },

  // ── Branch 3: Fortification ──
  {
    id: 'FIELD_DUTIES',
    requires: ['CONSCRIPTION'],
    cost: 2,
    effects: [
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.GUARD, tag: UnitTag.BUILDANDCAPTURE },
    ],
  },
  {
    id: 'HOLD_GROUND',
    requires: ['FIELD_DUTIES'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'FLAG', flag: TechFlag.HOLD_GROUND },
    ],
  
    textParams: { defenseBonus: ABILITIES.HOLD_GROUND_DEFENSE_BONUS },
  },
  {
    id: 'FIELDWORK',
    requires: ['FIELD_DUTIES'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.SPEARMAN, tag: UnitTag.FIELDWORK },
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.SWORDSMAN, tag: UnitTag.FIELDWORK },
      //{ type: 'UNIT_COST_MOD',  unitType: UnitType.SPEARMAN, resource: 'wood', amount: 1 },
      //{ type: 'UNIT_COST_MOD',  unitType: UnitType.SWORDSMAN, resource: 'wood', amount: 1 },
    ],
  
    textParams: { woodCost: BUILDING_DEFINITIONS.OUTPOST.constructionCost.wood, hpMultiplier: ABILITIES.FIELDWORK_HP_MULTIPLIER },
  },
  {
    id: 'UNLOCK_SWORDSMAN',
    requires: ['FIELD_DUTIES'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'UNLOCK_UNIT', unitType: UnitType.SWORDSMAN },
      //{ type: 'UNIT_COST_MOD', unitType: UnitType.SWORDSMAN, resource: 'iron', amount: 1 },
    ],
  
    textParams: { ironCost: ABILITIES.SWORDSMAN_RECRUIT_IRON_COST },
  },
  {
    id: 'SWORDSMAN_CLEAVE',
    requires: ['UNLOCK_SWORDSMAN'],
    cost: 4,
    effects: [
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.SWORDSMAN, tag: UnitTag.CLEAVE },
    ],
  
    textParams: { damagePercent: ABILITIES.CLEAVE_DAMAGE_MULTIPLIER * 100 },
  },
  {
    id: 'PHALANX_FORMATION',
    requires: ['HOLD_GROUND'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.GUARD, tag: UnitTag.PHALANX },
      //{ type: 'UNIT_COST_MOD',  unitType: UnitType.GUARD, resource: 'iron', amount: 1 },
    ],
  
    textParams: { defenseBonus: ABILITIES.PHALANX_DEFENSE_BONUS_PER_CARRIER, attackBonus: ABILITIES.PHALANX_ATTACK_BONUS_PER_ALLY },
  },

  // ── Branch 4: Reconnaissance ──
  {
    id: 'BIG_EYES',
    requires: ['CONSCRIPTION'],
    cost: 2,
    effects: [
      { type: 'UNIT_STAT_MOD', unitType: UnitType.SCOUT, stat: 'discoverRadius', mode: 'add', value: ABILITIES.SCOUT_DISCOVER_BONUS },
      //{ type: 'UNIT_COST_MOD',  unitType: UnitType.SCOUT, resource: 'wood', amount: 1 },
    ],
  
    textParams: { discoverBonus: ABILITIES.SCOUT_DISCOVER_BONUS },
  },
  {
    id: 'ASSASSIN',
    requires: ['BIG_EYES'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.SCOUT, tag: UnitTag.ASSASSIN },
      //{ type: 'UNIT_COST_MOD',  unitType: UnitType.SCOUT, resource: 'iron', amount: 1 },
    ],
  
    textParams: { damageMultiplier: ABILITIES.ASSASSIN_DAMAGE_MULTIPLIER },
  },
  {
    id: 'PATCH_UP',
    requires: ['BIG_EYES'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.SCOUT, tag: UnitTag.PATCHUP },
      //{ type: 'UNIT_COST_MOD',  unitType: UnitType.SCOUT, resource: 'wood', amount: 2 },
    ],
  
    textParams: { healAmount: ABILITIES.PATCHUP_HEAL_AMOUNT },
  },
  {
    id: 'BRIDGEBUILDER',
    requires: ['BIG_EYES'],
    cost: 4,
    effects: [
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.SCOUT, tag: UnitTag.BRIDGE_BUILDER },
      { type: 'UNLOCK_BUILDING', buildingType: BuildingType.BRIDGE },
    ],
  
    textParams: { woodCost: BUILDING_DEFINITIONS.BRIDGE.constructionCost.wood, gapTiles: ABILITIES.BRIDGEBUILDER_GAP_TILES },
  },

  // ── Branch 5: Stronghold Development ──
  {
    id: 'WALLED_SETTLEMENT',
    requires: ['CONSCRIPTION'],
    cost: 2,
    effects: [
      { type: 'STRONGHOLD_CAP_MOD', capType: 'farmer', amount: ABILITIES.WALLED_SETTLEMENT_FARMER_BONUS },
      { type: 'FLAT_INCOME_MOD', resource: ResourceType.WOOD, amount: ABILITIES.WALLED_SETTLEMENT_WOOD_AMOUNT, requiresBuilding: BuildingType.STRONGHOLD },
      { type: 'FLAT_INCOME_MOD', resource: ResourceType.IRON, amount: ABILITIES.WALLED_SETTLEMENT_IRON_AMOUNT, requiresBuilding: BuildingType.STRONGHOLD },
    ],
  
    textParams: { farmerBonus: ABILITIES.WALLED_SETTLEMENT_FARMER_BONUS, ironAmount: ABILITIES.WALLED_SETTLEMENT_IRON_AMOUNT, woodAmount: ABILITIES.WALLED_SETTLEMENT_WOOD_AMOUNT },
  },
  {
    // Placed after WALLED_SETTLEMENT - an advanced mining technique that
    // unlocks the Deep Mine, a more productive alternative to the standard Mine on mountains.
    id: 'DEEP_MINING',
    requires: ['WALLED_SETTLEMENT'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'UNLOCK_BUILDING', buildingType: BuildingType.DEEP_MINE },
    ],
  
    textParams: { deepMineIron: RESOURCES.DEEP_MINE_IRON_PER_TURN, mineIron: RESOURCES.MINE_IRON_PER_TURN },
  },
  {
    id: 'CITADEL',
    requires: ['WALLED_SETTLEMENT'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'STRONGHOLD_CAP_MOD', capType: 'noble', amount: ABILITIES.CITADEL_NOBLE_BONUS },
      { type: 'UNIT_STAT_MOD', unitType: UnitType.SCOUT, stat: 'maxHp', mode: 'add', value: ABILITIES.CITADEL_HP_BOOST },
      { type: 'UNIT_STAT_MOD', unitType: UnitType.GUARD, stat: 'maxHp', mode: 'add', value: ABILITIES.CITADEL_HP_BOOST },
    ],
  
    textParams: { nobleBonus: ABILITIES.CITADEL_NOBLE_BONUS, hpBoost: ABILITIES.CITADEL_HP_BOOST },
  },
  {
    id: 'NOBLE_HERITAGE',
    requires: ['CITADEL'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.RIDER,  tag: UnitTag.ELITE },
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.GUARD,  tag: UnitTag.ELITE },
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.SIEGE,  tag: UnitTag.ELITE },
    ],
  
    textParams: { hpBonus: ABILITIES.ELITE_MAX_HP_BONUS },
  },
  {
    id: 'MASTER_RECRUITER',
    requires: ['NOBLE_HERITAGE'],
    cost: 9,
    effects: [
      { type: 'SPECIALIST_SLOT_MOD', value: 1 },
    ],
  
    textParams: { slotCount: ABILITIES.MASTER_RECRUITER_SLOT_COUNT },
  },

  // ── Branch 1 (Cavalry) deep upgrades ──────────────────────────────────────
  {
    id: 'LANCE_CHARGE',
    requires: ['A_NOBLE_STEAD'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.RIDER, tag: UnitTag.LANCE_CHARGE },
      { type: 'REMOVE_UNIT_TAG', unitType: UnitType.RIDER, tag: UnitTag.BUILDANDCAPTURE },
      //{ type: 'UNIT_COST_MOD',  unitType: UnitType.RIDER, resource: 'iron', amount: 2 },
    ],
  
    textParams: { attackBonus: ABILITIES.LANCE_CHARGE_ATTACK_BONUS },
  },
  {
    id: 'KNIGHTS',
    requires: ['A_NOBLE_STEAD'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.RIDER, tag: UnitTag.KNIGHT },
      //{ type: 'UNIT_COST_MOD',  unitType: UnitType.RIDER, resource: 'iron', amount: 1 },
    ],
  
    textParams: { maxHpBonus: ABILITIES.KNIGHT_MAX_HP_BONUS },
  },
  {
    id: 'HIT_AND_RUN',
    requires: ['LANCE_CHARGE'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'GRANT_UNIT_TAG',  unitType: UnitType.RIDER, tag: UnitTag.HIT_AND_RUN },
      //{ type: 'UNIT_COST_MOD',   unitType: UnitType.RIDER, resource: 'wood', amount: 1 },
    ],
  
    textParams: { moveCount: ABILITIES.HIT_AND_RUN_MOVE_COUNT, postAttackMoveRange: ABILITIES.HIT_AND_RUN_POST_ATTACK_MOVE_RANGE, defensePenalty: Math.abs(ABILITIES.HIT_AND_RUN_DEFENSE_MOD) },
  },
  {
    id: 'OUTRIDERS',
    requires: ['KNIGHTS'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'GRANT_UNIT_TAG',  unitType: UnitType.RIDER, tag: UnitTag.OUTRIDER },
      //{ type: 'UNIT_COST_MOD',   unitType: UnitType.RIDER, resource: 'wood', amount: 1 },
    ],
  
    textParams: { moveBonus: ABILITIES.OUTRIDER_MOVE_BONUS },
  },

  // ── Branch 2 (Ranged) deep upgrades ───────────────────────────────────────
  {
    id: 'COVER',
    requires: ['FAR_REACH'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.ARCHER,      tag: UnitTag.COVER },
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.CROSSBOWMAN, tag: UnitTag.COVER },
    ],
  },
  {
    id: 'SKIRMISHER',
    requires: ['COVER'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.ARCHER, tag: UnitTag.SKIRMISHER },
    ],
  
    textParams: { moveBonus: ABILITIES.SKIRMISHER_MOVE_BONUS },
  },
  {
    id: 'PIN_DOWN',
    requires: ['FAR_REACH'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.ARCHER, tag: UnitTag.PIN_DOWN },
      //{ type: 'UNIT_COST_MOD',  unitType: UnitType.ARCHER, resource: 'iron', amount: 2 },
    ],
  
    textParams: { stunChancePct: Math.round(ABILITIES.PIN_DOWN_STUN_CHANCE * 100), stunTurns: ABILITIES.PIN_DOWN_STUN_TURNS },
  },
  {
    id: 'DISTRACTION',
    requires: ['PIN_DOWN'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.ARCHER, tag: UnitTag.DISTRACTION },
    ],
  
    textParams: { defenseReduction: ABILITIES.DISTRACTION_DEF_REDUCTION, attackReduction: Math.abs(ABILITIES.DISTRACTION_ATTACK_MOD) },
  },

  // ── Branch 3 (Fortification) deep upgrade ─────────────────────────────────
  {
    id: 'PREVENTIVE_STRIKE',
    requires: ['SIEGE_WORKS'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.SIEGE, tag: UnitTag.PREVENTIVE_STRIKE },
      //{ type: 'UNIT_COST_MOD',  unitType: UnitType.SIEGE, resource: 'wood', amount: 2 },
    ],
  
    textParams: { shotsPerTurn: ABILITIES.PREVENTIVE_STRIKE_SHOTS_PER_TURN, damagePercent: ABILITIES.PREVENTIVE_STRIKE_DAMAGE_PERCENT },
  },

  // ── Arcane tree root and four specialization paths ─────────────────────────
  {
    id: 'ARCANE_AWAKENING',
    requires: [],
    tree: TechTreeId.ARCANE,
    effects: [
      { type: 'UNLOCK_BUILDING', buildingType: BuildingType.CRYSTAL_CHAMBER },
    ],
  },
  {
    id: 'CRYSTAL_MAGE',
    requires: ['ARCANE_AWAKENING'],
    cost: 2,
    effects: [
      { type: 'UNLOCK_UNIT', unitType: UnitType.CRYSTAL_MAGE },
      { type: 'UNLOCK_SPELL', spellId: SpellId.TRANSPOSE },
      { type: 'UNLOCK_SPELL', spellId: SpellId.FROSTCRAFT },
    ],
  },
  {
    id: 'NECROMANCER',
    requires: ['ARCANE_AWAKENING'],
    cost: 2,
    effects: [
      { type: 'UNLOCK_UNIT', unitType: UnitType.NECROMANCER },
      { type: 'UNLOCK_SPELL', spellId: SpellId.TRANSPOSE },
      { type: 'UNLOCK_SPELL', spellId: SpellId.FROSTCRAFT },
    ],
  },
  {
    id: 'EMBER_CULTIST',
    requires: ['ARCANE_AWAKENING'],
    cost: 2,
    effects: [
      { type: 'UNLOCK_UNIT', unitType: UnitType.EMBER_CULTIST },
      { type: 'UNLOCK_SPELL', spellId: SpellId.TRANSPOSE },
      { type: 'UNLOCK_SPELL', spellId: SpellId.FROSTCRAFT },
    ],
  },
  {
    id: 'ARCANE_STUDIES',
    requires: ['ARCANE_AWAKENING'],
    cost: 2,
    effects: [{ type: 'FLAG', flag: TechFlag.ARCANE_SHIELD }],
    textParams: { shieldHp: MAGE.ARCANE_SHIELD_MAX_HP, regen: MAGE.ARCANE_SHIELD_REGEN },
  },
  // Crystal path: Khyrons are recruited from resonating Chambers.
  {
    id: 'CRYSTAL_KHYRON',
    requires: ['CRYSTAL_MAGE'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'UNLOCK_UNIT', unitType: UnitType.CRYSTAL_KHYRON },
    ],
    textParams: { ironCost: UNIT_DEFINITIONS.CRYSTAL_KHYRON.cost.iron, crystalCost: UNIT_DEFINITIONS.CRYSTAL_KHYRON.cost.crystals ?? 0 },
  },
  {
    id: 'CONCENTRATION',
    requires: ['ARCANE_STUDIES'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [{ type: 'FLAG', flag: TechFlag.CONCENTRATION }],
  },
  {
    id: 'CHAMBER_HEALING',
    requires: ['ARCANE_STUDIES'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [{ type: 'FLAG', flag: TechFlag.CHAMBER_HEALING }],
  },
  {
    id: 'CRYSTAL_LIGHTNING',
    requires: ['CRYSTAL_KHYRON'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.CRYSTAL_LIGHTNING },
    ],
  },
  {
    id: 'TAUNT',
    requires: ['CRYSTAL_MAGE'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.TAUNT },
    ],
  },
  {
    id: 'STONE_SKIN',
    requires: ['TAUNT'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.STONE_SKIN },
    ],
  },

  // ── Ember path ────────────────────────────────────────────────────────────
  {
    id: 'BLOOD_FRENZY',
    requires: ['BRANDMARK_HEAL'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.BLOOD_FRENZY },
    ],
  },
  {
    id: 'EMBERBIND',
    requires: ['BRANDMARK_HEAL'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.EMBERBIND },
    ],
  },
  {
    id: 'CORRUPTED_QORK',
    requires: ['EMBERBIND'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[3],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.CORRUPTED_QORK },
    ],
  },
  {
    id: 'BRANDMARK_HEAL',
    requires: ['EMBER_CULTIST'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.BRANDMARK_HEAL },
    ],
  },
  {
    id: 'CRYSTAL_TOWER',
    requires: ['CRYSTAL_KHYRON'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.CRYSTAL_TOWER },
      { type: 'UNLOCK_BUILDING', buildingType: BuildingType.CRYSTAL_TOWER },
    ],
  },
  // Crystal Cave is on the Crystal path, parallel to Crystal Khyron.
  // Unlocks
  // the Crystal Cave spell which conjures the cave building on a mountain
  // tile in range; the cave can then recruit a single life-bound Crystal
  // Drake during a resonance window.
  {
    id: 'CRYSTAL_CAVE',
    requires: ['CRYSTAL_MAGE'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.CRYSTAL_CAVE },
      { type: 'UNLOCK_UNIT',  unitType: UnitType.CRYSTAL_DRAKE },
    ],
  },
  {
    id: 'CRYSTALLIZE',
    requires: ['CRYSTAL_MAGE'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.CRYSTALLIZE },
    ],
  },
  {
    id: 'PORTAL',
    requires: ['CRYSTAL_CAVE'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.PORTAL },
    ],
  },

  // ── Necromancer path ─────────────────────────────────────────────────────
  {
    id: 'RAISE_SKELETON',
    requires: ['NECROMANCER'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'UNLOCK_UNIT',  unitType: UnitType.SKELETON },
      { type: 'UNLOCK_SPELL', spellId: SpellId.RAISE_SKELETON },
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.SPEARMAN, tag: UnitTag.LEAVES_GRAVESTONE },
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.SCOUT,    tag: UnitTag.LEAVES_GRAVESTONE },
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.GUARD,    tag: UnitTag.LEAVES_GRAVESTONE },
    ],
  },
  {
    id: 'SUMMON_GHOUL',
    requires: ['RAISE_SKELETON'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.SUMMON_GHOUL },
    ],
  },
  {
    id: 'DEATHS_DOOR',
    requires: ['NECROMANCER'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.DEATHS_DOOR },
    ],
  },
  {
    id: 'GRAVE_BLESSING',
    requires: ['DEATHS_DOOR'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [{ type: 'UNLOCK_SPELL', spellId: SpellId.GRAVE_BLESSING }],
  },
  // ── Necromancer path branch a: utility ──────────────────────────────────
  {
    id: 'GRAVE_TRAP',
    requires: ['RAISE_SKELETON'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.GRAVE_TRAP },
    ],
  },
  {
    id: 'EMBER_ROT',
    requires: ['GRAVE_TRAP'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[3],
    effects: [{ type: 'UNLOCK_SPELL', spellId: SpellId.EMBER_ROT }],
  },
  {
    id: 'GRAVE_MARK',
    requires: ['RAISE_SKELETON'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.GRAVE_MARK },
    ],
  },
  {
    id: 'EMBALM',
    requires: ['GRAVE_MARK'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[3],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.EMBALM },
    ],
  },
 // {
  //  id: 'GRAVE_HARVEST',
  //  requires: ['GRAVE_TRAP'],
  //  cost: 7,
   // effects: [
 //     { type: 'FLAG', flag: TechFlag.GRAVE_HARVEST },
 //   ],
  
 //   textParams: { chancePercent: MAGE.GRAVE_HARVEST_CRYSTAL_CHANCE, crystalAmount: ABILITIES.GRAVE_HARVEST_CRYSTAL_AMOUNT },
//  },
      
  // ── Necromancer path branch b: gravestone expansion ──────────────────────
  {
    id: 'GRAVE_WARRIORS',
    requires: ['RAISE_SKELETON'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.RIDER,    tag: UnitTag.LEAVES_GRAVESTONE },
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.SWORDSMAN, tag: UnitTag.LEAVES_GRAVESTONE },
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.ARCHER,   tag: UnitTag.LEAVES_GRAVESTONE },
      { type: 'GRANT_UNIT_TAG', unitType: UnitType.CROSSBOWMAN, tag: UnitTag.LEAVES_GRAVESTONE },
    ],
  },
//  {
  //  id: 'GRAVE_ENGINES',
  //  requires: ['GRAVE_WARRIORS'],
  //  cost: 7,
 //   effects: [
  //    { type: 'GRANT_UNIT_TAG', unitType: UnitType.SIEGE, tag: UnitTag.LEAVES_GRAVESTONE },
  //  ],
//  },

  // ── Arcane Studies path ───────────────────────────────────────────────────
  {
    id: 'EXPLODE',
    requires: ['EMBER_CULTIST'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.EXPLODE },
    ],
  },
  {
    id: 'LAVA_MOLD',
    requires: ['EXPLODE'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.LAVA_MOLD },
    ],
  },
  {
    id: 'BLOOD_RUSH',
    requires: ['EXPLODE'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.BLOOD_RUSH },
    ],
  },
  {
    id: 'SPELL_REACH',
    requires: ['ARCANE_STUDIES'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[1],
    effects: [
      { type: 'UNIT_STAT_MOD', unitType: UnitType.CRYSTAL_MAGE, stat: 'attackRange', mode: 'add', value: MAGE.SPELL_RANGE_BONUS },
      { type: 'UNIT_STAT_MOD', unitType: UnitType.NECROMANCER, stat: 'attackRange', mode: 'add', value: MAGE.SPELL_RANGE_BONUS },
      { type: 'UNIT_STAT_MOD', unitType: UnitType.EMBER_CULTIST, stat: 'attackRange', mode: 'add', value: MAGE.SPELL_RANGE_BONUS },
    ],
  
    textParams: { rangeBonus: MAGE.SPELL_RANGE_BONUS, totalRange: UNIT_DEFINITIONS.CRYSTAL_MAGE.attackRange + MAGE.SPELL_RANGE_BONUS },
  },
  {
    id: 'AMPLIFICATION',
    requires: ['SPELL_REACH'],
    cost: ARCANE_RESEARCH_COST_BY_DEPTH[2],
    effects: [
      { type: 'UNLOCK_SPELL', spellId: SpellId.AMPLIFICATION },
    ],
  },

];

const TECH_NODE_BY_ID = new Map(TECH_TREE.map((node) => [node.id, node]));

export function getTechRootId(id: TechId): TechId {
  let node = TECH_NODE_BY_ID.get(id);
  while (node?.requires.length) {
    const parent = TECH_NODE_BY_ID.get(node.requires[0]);
    if (!parent || parent === node) break;
    node = parent;
  }
  return node?.id ?? id;
}

export function getTechTreeId(id: TechId): TechTreeId {
  return TECH_NODE_BY_ID.get(getTechRootId(id))?.tree ?? TechTreeId.SECULAR;
}

export function getTechDepth(id: TechId): number {
  let node = TECH_NODE_BY_ID.get(id);
  let depth = 0;
  while (node?.requires.length) {
    const parent = TECH_NODE_BY_ID.get(node.requires[0]);
    if (!parent || parent === node) break;
    depth++;
    node = parent;
  }
  return depth;
}

export const TECH_PATH_BY_ENTRY_NODE: Record<string, MagicPath> = {
  CRYSTAL_MAGE: MagicPath.CRYSTAL,
  NECROMANCER: MagicPath.NECRO,
  EMBER_CULTIST: MagicPath.EMBER,
  ARCANE_STUDIES: MagicPath.ARCANE,
};

export function getTechMagicPath(id: TechId): MagicPath | null {
  let node = TECH_NODE_BY_ID.get(id);
  while (node?.requires.length) {
    if (node.id in TECH_PATH_BY_ENTRY_NODE) return TECH_PATH_BY_ENTRY_NODE[node.id];
    const parent = TECH_NODE_BY_ID.get(node.requires[0]);
    if (!parent || parent === node) break;
    node = parent;
  }
  return null;
}
