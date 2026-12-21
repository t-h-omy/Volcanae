import { AI_RECRUITMENT, AI_SCORING, AI_TRACE, SAVE, SPAWN_BUDGET, UNIT_DEFINITIONS } from './gameConfig';
import { getSlotCheckpoint, getSlotMeta } from './saveSystem';
import { getTraceStatus, readRun } from './aiTraceStore';
import { ACTION_TABLE, AI_ROW_COLUMNS, GAMEPLAY_TRACE_SCHEMA_VERSION, RESOURCE_LEDGER_SCHEMA_VERSION, OUTCOME_BITS, STOP_TABLE, TERM_TABLE, getOutcomeBitMask, getStopCode, type AiRow, type AiTraceChunk, type AiTraceMeta, type AiTraceUnitIdentity, type AiUnitRow } from './aiTrace';
import { edgeCircleDistance } from './rangeUtils';

export type TraceExportMode = 'full' | 'noTerms' | 'flaggedOnly';

type ExportRow = [...AiRow, string[]];

type FoldedUnitRow = AiUnitRow;

type SummaryRow = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  [number, number],
  number,
  AiTraceChunk['summary']['budget'],
  Record<number, number>,
  Record<number, number>,
  number,
  number,
  number,
  number,
  number,
  number[],
  AiTraceChunk['summary']['threats'],
];

type ActionStatsRow = [string, number, number, number | null, number | null, number | null, boolean, string | null];

const TRACE_EXPORT_SCHEMA_VERSION = 3;

const ANALYSIS_GUIDE = [
  'import json, pandas as pd',
  'd = json.load(open(PATH))',
  'rows = pd.DataFrame(d["rows"], columns=d["columns"])',
  'turns = pd.DataFrame(d["summaries"]["rows"], columns=d["summaries"]["columns"])',
  'units = pd.DataFrame(d["units"]["rows"], columns=d["units"]["columns"])',
  'registry = pd.DataFrame(d["unitRegistry"]["rows"], columns=d["unitRegistry"]["columns"])',
  'gameplay = d["gameplay"]',
  'gameplay schema version is independent of the legacy AI trace schema version',
  'meta.schemaVersion remains the legacy AI trace schema. meta.exportSchemaVersion identifies additions to the export envelope.',
  'meta.game and meta.recordingGameVersion retain the original recording version, meta.exportGameVersion is the version creating this export, and meta.saveFormatVersion is the associated save format or null when unavailable.',
  'meta.gameVersionHistory lists recorded version ranges from AI chunks and gameplay events where versions were captured. Missing historical versions are not reconstructed.',
  'gameplay events use runId:turn:sequence IDs, monotonic by commit order, with stable commit IDs for idempotent writes',
  'PLAYER records committed player-phase changes, ENEMY records committed enemy resolution, and TRANSITION records phase boundaries and run transitions',
  'events are ordered by sequence; boundary snapshots capture opening, pre-enemy, saved, resumed, and closing states',
  'save checkpoints bind runId, turn, game phase, last committed event sequence, turn completion, run completion and outcome, and pending transition',
  'only the boundary matching the verified save checkpoint ID is used for legacy interval comparisons; phase boundaries are not saved checkpoints',
  'loading an earlier checkpoint removes later events and boundaries, including later commits in the same turn',
  'complete means the phase ended with continuous recording and all committed changes were observed, partial means only some commits or a boundary were observed, unavailable means storage prevented observation',
  'coverage intervals distinguish missing phases from empty phases; null means unknown or unverified, and a missing segment is not proof of no actions',
  'historicalGameplayUnavailable is true when gameplay coverage is absent, partial, or from an older gameplay schema. Older intervals remain explicitly missing.',
  'STATE_PATCH payloads are committed-state deltas, not animation replay events; no Immer draft is retained',
  'GAMEPLAY_LEDGER events are derived once from committed Zustand state, not AI decision rows or animation playback',
  'resourceLedger is independent of AI decision rows and reports signed committed transactions, source and phase aggregates, and stock reconciliation',
  'resourceLedger.schemaVersion identifies the optional resource-ledger schema independently of the gameplay and legacy AI schemas',
  'resource transaction amounts are actual mutations, not income projections; upkeep due, paid, and unpaid are separate and clamped/all-or-nothing rules are preserved',
  'resource opening and closing stocks come from observed recording-baseline and verified save-checkpoint boundaries; missing baseline or checkpoint means balance cannot be verified',
  'resourceBalanceDiscrepancy is opening stock plus observed signed transactions minus closing stock. A nonzero value is reported and never repaired with a synthetic balancing transaction',
  'UNCLASSIFIED_SOURCE and UNCLASSIFIED_SINK identify mutations whose precise source or sink was not available at the commit boundary',
  'Resource source labels include BASE_PRODUCTION, KILN_BONUS, LUMBER_MILL_BONUS, TECH_PRODUCTION, FLAT_INCOME, BUILDING_UPKEEP, UNIT_UPKEEP, SPECIALIST_UPKEEP, RECRUITMENT, CONSTRUCTION, TECH, SPELL_CAST, MARKET, MARKET_SPECIALIST, MARKET_RESTOCK, RESONANCE, ECHO_WARDEN, GRAVE_HARVEST, CRYSTAL_TOWER_KILL, EMBER_DEMON_KILL, STRONGHOLD_CAPTURE, LAVA_CONSUMPTION, CAVE_SPECIALIST_ROBBERY, GARGOYLE_RAISE, and DEBUG',
  'Market offer exchanges are represented by separate give and gain transactions, including when both legs use the same currency',
  'Upkeep due, actually paid, and unpaid are reported by currency. Building and unit upkeep are clamped to available stock. Specialist upkeep is paid all-or-nothing',
  'Probabilistic production records only a realized grant. Failed rolls are not replayed for telemetry and zero-income turns are marked separately',
  'Transactions observed at a store commit can have unknown source attribution. Their stock delta is explicit and any source gap is retained in commitDiscrepancies',
  'The canonical ledger reports clamped HP lost separately from Arcane Shield absorption, and leaves source or cause unknown when the commit does not establish provenance',
  'Player attack and spell counts include only successful committed store actions; zero-damage attacks are still actions',
  'Per-turn player damage includes phase breakdowns, and unit/building/unknown sources remain distinct',
  'Legacy unitsKilled and unitsLost are written by combatSystem.ts, movementSystem.ts, graveZoneSystem.ts, infestedSystem.ts, spellSystem.ts, enemySystem.ts, tileStatusSystem.ts, corruptedQorkSystem.ts, buildingRemoval.ts, tunnelSystem.ts, lavaSystem.ts, and gameStore.ts. They use path-specific faction credit, include some combat and environmental removals, and do not cover every exit or consistently classify conversions and replacements.',
  'Legacy damageDealt and damageReceived are written by combatSystem.ts, enemySystem.ts, spellSystem.ts, tunnelSystem.ts, and gameStore.ts. Combat includes primary hits, counters, and unit/building attacks, while secondary splash or cleave damage and environmental damage are not uniformly added.',
  'Legacy damage counters use selected calculated hit amounts rather than a canonical HP ledger. CombatResult-based writes can include overkill and damage absorbed by shields, while other direct writes vary by path.',
  'Legacy stats checkpoints come from saved state boundaries; compare deltas only within an explicitly observed interval, never lifetime totals against partial telemetry',
  'gameStats.unitsRecruited has one writer: resourceSystem.recruitUnit increments it after a successful player building recruit. Summons, starting roster, conversions, scripted grants, and replacements are not paid recruitment.',
  'paidRecruitments are committed acquisition records created only when a player unit is actually inserted by recruitUnit; resourceTransactionIds reference the existing resourceLedger entries and costs are not added a second time.',
  'Other acquisitionKind values separate spell summons, specialist summons, scripted grants, replacements, and other spawns. Faction changes such as conversions are reported separately. Units already present at the recording baseline appear in its roster snapshot without an invented creation event.',
  'Recruitment reconciliation compares canonical paidRecruitments with the unitsRecruited boundary delta only for the verified recording-baseline-to-checkpoint interval. Any discrepancy remains explicit.',
  'Boundary recruitmentSnapshot is captured from the same state as the roster and includes full faction/type composition, helper-derived population usage/capacity, current recruitment building identities, and shared/per-instance cap data. Null means unavailable, not zero.',
  'Boundary recruitment building capacity groups report shared limits once per type; CRYSTAL_CAVE per-instance usage is separately identified. Unbounded limits serialize as null with unbounded=true.',
  'eventDeltas compares ledger deltas only from the latest recording baseline through the latest saved checkpoint; allObservedEventDeltas is the full retained trace total',
  'allObservedEventDeltas is null when no legacy counter deltas were observed. A numeric subtotal includes an explicit coverage status and is a campaign total only when allObservedEventDeltasCampaignTotal is true.',
  'validation.status describes validation coverage and hard reconciliation failures. Per-check status distinguishes unavailable evidence from a confirmed discrepancy.',
  'validation.schemaVersion identifies the validation payload. Version 2 adds dimension-specific campaign, segment and turn results.',
  'validation.roster compares unit IDs, type, and faction across adjacent complete boundary snapshots. Acquisitions, exits, replacements, and faction changes are matched independently of death counters.',
  'validation.roster.terminalRoster is the authoritative roster snapshot at game over when one exists. activeRosterIdentityGaps lists malformed or unresolved active snapshot entries.',
  'validation.lifecycleIdentity checks only new gameplay schema exits. Historical AI unit rows may have blank type or unknown faction and remain unknown rather than being repaired from assumptions.',
  'The legacy units table retains its original schema-1 columns. Its historical spawnTurn value is not proof of a spawn. unitRegistry.spawnTurn and spawnBuildingId remain null unless reliable evidence exists.',
  'Gameplay boundary rosters register units observed at that boundary. These observations do not imply recruitment, spawn, or removal events.',
  'validation.actions counts committed GAMEPLAY_LEDGER actions by actionKind. Attack and spell counts do not include AI decision candidates or playback events.',
  'validation.damage counts hpLost only when actualHpDeltaKnown is true. Null damage is not zero. Gross hit loss is not compared with net boundary HP when healing or max-HP changes may intervene.',
  'validation.resources reports signed committed transactions, observed stock residuals, and transaction-to-stock-delta discrepancies. It does not infer a missing transaction to force balance.',
  'validation.recordingStorage reports serialized event and boundary bytes as a storage-overhead measure. Runtime CPU overhead is measured by the integration test and is not inferred by an export.',
  'validation.partialExport identifies filtered AI rows by export mode. Gameplay ledgers and boundaries remain available in full, noTerms, and flaggedOnly modes.',
  'validation.recruitment counts PAID_RECRUITMENT acquisitions only. Summons, conversions, scripted grants, replacements, and other spawns are separate categories.',
  'validation.legacyCounters reports canonical event totals beside observed gameStats deltas. Semantic differences are reported, not required to equal AI summary kills or losses.',
  'Example for new death identity: deaths = [x for e in d["gameplay"]["events"] if e["kind"] == "GAMEPLAY_LEDGER" for x in e["payload"].get("exits", []) if x.get("exitKind") == "death"]',
  'deaths = pd.DataFrame(deaths)',
  'deaths[["id", "type", "faction", "cause"]]',
  'Example for historical blank-type death rows: units = pd.DataFrame(d["units"]["rows"], columns=d["units"]["columns"])',
  'units = units[(units["deathTurn"] >= 0) & (units["type"] == "")]',
  'Example for historical rows without recorded death: legacy_no_death_candidates = units[units["deathTurn"] < 0]',
  'Old traces lack complete per-turn rosters, so these rows cannot prove absence or survival at a particular checkpoint.',
  'Example for historical unregistered survivors: roster_ids = {u["id"] for b in d["gameplay"]["boundaries"] for u in b["state"].get("units", [])}',
  'registered_ids = set(registry["id"])',
  'roster_ids - registered_ids reports missing AI observations only. It does not prove a gameplay roster defect.',
  'Example for non-AI-visible units and buildings: player_units = [u for b in d["gameplay"]["boundaries"] for u in b["state"].get("units", []) if u["faction"] == "PLAYER"]',
  'player_buildings = [v for b in d["gameplay"]["boundaries"] for v in b["state"].get("buildings", []) if v["faction"] == "PLAYER"]',
  'Example for absent phases and unknown checkpoint alignment: gaps = pd.DataFrame(d["gameplay"]["coverageIntervals"])',
  'gaps = gaps[(gaps["player"] != "complete") | (gaps["enemy"] != "complete") | (gaps["transition"] != "complete")]',
  'Example for the Campaign 83 sample boundary: summary_enemy_count = turns["eu"].iloc[-1]',
  'saved_enemy_count = sum(u["faction"] == "ENEMY" for u in matching_boundary["state"]["units"])',
  'A result of 32 versus 33 is a sampling-boundary discrepancy, not an automatic gameplay bug.',
  'Example for all player buildings versus AI references: gameplay buildings come from boundary state, while d["buildings"]["rows"] contains only buildings referenced by AI decisions.',
  'Known limitations: old schema-1 traces and version-29 saves do not contain historical per-turn gameplay events or trusted checkpoint IDs. Their exact checkpoint alignment is unknown and legacy stats are available only as saved cumulative values.',
  'A version-29 save without original checkpoint identifiers cannot be matched to a historical trace checkpoint. A terminal save boundary records the terminal state without asserting checkpoint identity.',
  'Known limitations: legacy AI rows are decision observations, not the full game roster. Missing AI observations do not imply unit death or absence, and legacy death counts are not a roster-conservation source.',
  'Known limitations: the Campaign 83 last AI summary samples 32 enemy units while its save contains 33. Treat this as a sampling-boundary discrepancy unless independent gameplay evidence establishes a defect.',
  'acts = {i: a for i, a in enumerate(d["legend"]["actions"])}',
].join('\n');

const SUMMARY_COLUMNS = [
  't', 'eu', 'pu', 'pHp', 'pAtk', 'pB', 'eHp', 'eAtk', 'eB', 'em', 'lf', 'front', 'sp', 'budget',
  'acts', 'stops', 'blocked', 'static', 'slot2', 'kills', 'losses', 'lockouts', 'threats',
] as const;

const UNIT_COLUMNS = ['uIdx', 'id', 'type', 'spawnTurn', 'spawnBuildingId', 'sx', 'sy', 'deathTurn', 'deathCause', 'maxLevel'] as const;
const ACTION_STATS_COLUMNS = ['action', 'candidate', 'won', 'winRate', 'avgScore', 'avgMargin', 'neverWins', 'dominantTerm'] as const;
const FLAG_COLUMN = 'flagNames';
const TERM_COLUMNS = new Set(['domTerm', 'terms', 'terms2']);
const DEFENSIVE_ACTIONS = new Set(['DEFEND_ENEMY_BUILDING', 'CONTEST_BUILDING', 'RETAKE_BUILDING', 'PROTECT_SPAWNER', 'INTERCEPT_CAPTOR']);
const MOVEMENT_ACTIONS = new Set([
  'INTERCEPT_CAPTOR', 'CONTEST_BUILDING', 'RETAKE_BUILDING', 'DEFEND_ENEMY_BUILDING', 'PROTECT_SPAWNER', 'PUSH_TO_STRONGHOLD',
  'PUSH_TO_ZONE_EDGE', 'SPREAD_TO_FLANK', 'MOVE_TO_PLAYER_BUILDING', 'MOVE_TO_NEUTRAL_BUILDING', 'MOVE_TO_UNIT',
  'ADVANCE_TOWARD_LAVA', 'FLANK_UNIT', 'SACRIFICE_TO_LAVA', 'BUILD_LAVA_LAIR', 'BUILD_INFERNAL_SANCTUM',
  'MOVE_TO_SAFE_RANGED_POSITION', 'MOVE_TO_PORTAL', 'CM_MOVE_AND_ATTACK', 'CM_RETURN_HOME', 'CM_PATROL',
]);
const EXPLODE_INDEX = ACTION_TABLE.indexOf('EXPLODE');
const SLID_MASK = getOutcomeBitMask(['SLID']);
const BRIDGE_USED_MASK = getOutcomeBitMask(['BRIDGE_USED']);
const DIED_MASK = getOutcomeBitMask(['DIED']);
const CLOSE_CALL_DELTA = AI_TRACE.CLOSE_CALL_DELTA;

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function sanitizeSlotName(name: string): string {
  return name.replace(/[^\w\s\-().]/g, '_').trim() || 'save';
}

function formatTimestamp(now: Date): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const hour = String(now.getHours()).padStart(2, '0');
  const minute = String(now.getMinutes()).padStart(2, '0');
  return `${year}${month}${day}-${hour}${minute}`;
}

function cloneRowWithFlags(row: AiRow, flagNames: string[]): ExportRow {
  return [
    row[0], row[1], row[2], row[3], row[4], row[5], [...row[6]], row[7], row[8], row[9], row[10], row[11],
    row[12], row[13], row[14], row[15], row[16], row[17], row[18], row[19], row[20], row[21], row[22], row[23],
    [...row[24]], row[25], row[26] ? row[26].map((entry) => [...entry] as [number, number]) : null,
    row[27] ? row[27].map((entry) => [...entry] as [number, number]) : null,
    [...flagNames],
  ];
}

function stripTermColumns(row: ExportRow): unknown[] {
  return row.filter((_, index) => ![25, 26, 27].includes(index));
}

function straightLineHasBridgeOpportunity(row: AiRow): boolean {
  if (row[12] === 0 || row[14] < 0 || row[15] < 0) return false;
  const dx = row[14] - row[7];
  const dy = row[15] - row[8];
  return dx === 0 || dy === 0 || Math.abs(dx) === Math.abs(dy);
}

function computeActionStats(rows: readonly AiRow[]): ActionStatsRow[] {
  const stats = ACTION_TABLE.map((actionName, actionIndex): ActionStatsRow => {
    let candidate = 0;
    let won = 0;
    const scores: number[] = [];
    const margins: number[] = [];
    const dominantTerms = new Map<number, number>();
    for (const row of rows) {
      if (row[6].includes(actionIndex)) candidate += 1;
      if (row[3] !== actionIndex) continue;
      won += 1;
      if (typeof row[4] === 'number') scores.push(row[4]);
      if (typeof row[4] === 'number' && typeof row[5] === 'number') margins.push(row[4] - row[5]);
      if (row[25] >= 0) {
        dominantTerms.set(row[25], (dominantTerms.get(row[25]) ?? 0) + 1);
      }
    }
    const dominantTerm = [...dominantTerms.entries()]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? null;
    return [
      actionName,
      candidate,
      won,
      candidate > 0 ? won / candidate : null,
      mean(scores),
      mean(margins),
      candidate >= 20 && won === 0,
      dominantTerm === null ? null : TERM_TABLE[dominantTerm] ?? null,
    ];
  });
  return stats.sort((a, b) => b[1] - a[1]);
}

function buildGameplayLedgerSummary(
  segments: Awaited<ReturnType<typeof readRun>>['gameplaySegments'],
  checkpoint: Awaited<ReturnType<typeof getSlotCheckpoint>>,
) {
  type Stats = { unitsKilled: number; unitsLost: number; damageDealt: number; damageReceived: number };
  type TurnStats = {
    turn: number;
    playerInitiatedAttackCount: number;
    playerSpellCastCount: number;
    playerDamageDealt: number;
    playerDamageReceived: number;
    creditedPlayerKills: number;
    uncreditedEnemyKills: number;
    playerUnitLosses: number;
    playerUnitExitsByPhase: Record<string, number>;
    playerUnitLossesByPhase: Record<string, number>;
    damageByPhase: Record<string, { playerDealt: number; playerReceived: number }>;
    legacyGameStatsDelta: Stats;
  };
  const perTurn = new Map<number, TurnStats>();
  const damageByActorAndVictim = new Map<string, Record<string, unknown>>();
  const exitsByVictim = new Map<string, Record<string, unknown>>();
  const buildingExits: Record<string, unknown>[] = [];
  const legacyTotal: Stats = { unitsKilled: 0, unitsLost: 0, damageDealt: 0, damageReceived: 0 };
  let legacyCounterObservationCount = 0;
  const legacyDeltasBySequence: Array<{ sequence: number; delta: Stats }> = [];
  const resourceTransactions: Array<Record<string, unknown> & { sequence: number; turn: number }> = [];
  const paidRecruitments: Array<Record<string, unknown> & { sequence: number; turn: number; phase: string }> = [];
  const resourceCommitDiscrepancies: Array<Record<string, unknown>> = [];
  const resourceObservedTurns: Array<{ sequence: number; turn: number; phase: string }> = [];
  const turnStats = (turn: number): TurnStats => {
    let value = perTurn.get(turn);
    if (!value) {
      value = {
        turn,
        playerInitiatedAttackCount: 0,
        playerSpellCastCount: 0,
        playerDamageDealt: 0,
        playerDamageReceived: 0,
        creditedPlayerKills: 0,
        uncreditedEnemyKills: 0,
        playerUnitLosses: 0,
        playerUnitExitsByPhase: {},
        playerUnitLossesByPhase: {},
        damageByPhase: {},
        legacyGameStatsDelta: { unitsKilled: 0, unitsLost: 0, damageDealt: 0, damageReceived: 0 },
      };
      perTurn.set(turn, value);
    }
    return value;
  };
  const addNumber = (target: Stats, source: Record<string, unknown> | undefined): void => {
    if (!source) return;
    for (const key of Object.keys(target) as (keyof Stats)[]) {
      if (typeof source[key] === 'number') target[key] += source[key] as number;
    }
  };
  const groupedAdd = (
    map: Map<string, Record<string, unknown>>,
    keyParts: unknown[],
    initial: Record<string, unknown>,
    amount: number,
  ): void => {
    const key = JSON.stringify(keyParts);
    const row = map.get(key) ?? initial;
    row.hpLost = Number(row.hpLost ?? 0) + amount;
    map.set(key, row);
  };

  for (const segment of segments) {
    for (const event of segment.events) {
      if (event.kind !== 'GAMEPLAY_LEDGER') continue;
      const payload = event.payload;
      const action = payload.action && typeof payload.action === 'object'
        ? payload.action as Record<string, unknown>
        : null;
      const turn = typeof action?.turn === 'number' ? action.turn : segment.turn;
      const summary = turnStats(turn);
      if (action?.playerInitiated === true) {
        const actionKind = String(action.actionKind ?? '');
        if (actionKind.startsWith('ATTACK_')) summary.playerInitiatedAttackCount += 1;
        if (actionKind === 'CAST_SPELL') summary.playerSpellCastCount += 1;
      }

      const legacyDelta = payload.legacyGameStatsDelta as Record<string, unknown> | undefined;
      addNumber(summary.legacyGameStatsDelta, legacyDelta);
      addNumber(legacyTotal, legacyDelta);
      if (legacyDelta) {
        legacyCounterObservationCount += 1;
        legacyDeltasBySequence.push({
          sequence: event.sequence,
          delta: {
            unitsKilled: typeof legacyDelta.unitsKilled === 'number' ? legacyDelta.unitsKilled : 0,
            unitsLost: typeof legacyDelta.unitsLost === 'number' ? legacyDelta.unitsLost : 0,
            damageDealt: typeof legacyDelta.damageDealt === 'number' ? legacyDelta.damageDealt : 0,
            damageReceived: typeof legacyDelta.damageReceived === 'number' ? legacyDelta.damageReceived : 0,
          },
        });
      }
      if (Array.isArray(payload.resourceTransactions)) {
        for (const transaction of payload.resourceTransactions as Record<string, unknown>[]) {
          resourceTransactions.push({ ...transaction, sequence: event.sequence, turn: segment.turn });
        }
      }
      if (Array.isArray(payload.acquisitions)) {
        for (const acquisition of payload.acquisitions as Record<string, unknown>[]) {
          if (acquisition.acquisitionKind !== 'PAID_RECRUITMENT') continue;
          paidRecruitments.push({
            ...acquisition,
            sequence: event.sequence,
            turn: typeof acquisition.turn === 'number' ? acquisition.turn : segment.turn,
            phase: typeof acquisition.phase === 'string' ? acquisition.phase : event.phase,
          });
        }
      }
      const observedResourceDelta = payload.resourceStockDelta as Record<string, unknown> | undefined;
      if (payload.resourceLedgerObserved === true) {
        resourceObservedTurns.push({ sequence: event.sequence, turn: segment.turn, phase: event.phase });
      }
      if (observedResourceDelta) {
        for (const resource of ['IRON', 'WOOD', 'CRYSTALS'] as const) {
          const observed = observedResourceDelta[resource];
          if (typeof observed !== 'number') continue;
          const entries = Array.isArray(payload.resourceTransactions)
            ? payload.resourceTransactions as Record<string, unknown>[]
            : [];
          const accounted = entries
            .filter((entry) => entry.resource === resource)
            .reduce((sum, entry) => sum + (typeof entry.amount === 'number' ? entry.amount : 0), 0);
          if (accounted !== observed) {
            resourceCommitDiscrepancies.push({
              sequence: event.sequence,
              turn: segment.turn,
              phase: event.phase,
              resource,
              observedStockDelta: observed,
              recordedTransactions: accounted,
              discrepancy: accounted - observed,
            });
          }
        }
      }

      const damageEntries = [
        ...(Array.isArray(payload.damage) ? payload.damage : []),
        ...(Array.isArray(payload.buildingDamage) ? payload.buildingDamage : []),
      ] as Record<string, unknown>[];
      for (const damage of damageEntries) {
        const source = damage.source && typeof damage.source === 'object'
          ? damage.source as Record<string, unknown>
          : null;
        const target = damage.target && typeof damage.target === 'object'
          ? damage.target as Record<string, unknown>
          : null;
        const hpLost = typeof damage.hpLost === 'number' ? damage.hpLost : 0;
        const phase = String(action?.phase ?? event.phase);
        const phaseDamage = summary.damageByPhase[phase] ?? { playerDealt: 0, playerReceived: 0 };
        const sourceFaction = source?.faction ?? null;
        const targetFaction = target?.faction ?? null;
        if (sourceFaction === 'PLAYER') {
          summary.playerDamageDealt += hpLost;
          phaseDamage.playerDealt += hpLost;
        }
        if (targetFaction === 'PLAYER') {
          summary.playerDamageReceived += hpLost;
          phaseDamage.playerReceived += hpLost;
        }
        summary.damageByPhase[phase] = phaseDamage;
        groupedAdd(damageByActorAndVictim, [
          turn,
          phase,
          source?.type ?? null,
          source?.entityKind ?? (damage.sourceUnknown ? 'unknown' : null),
          sourceFaction,
          target?.type ?? null,
          target?.entityKind ?? null,
          targetFaction,
          damage.mechanism ?? 'unknown',
        ], {
          turn,
          phase,
          actorType: source?.type ?? null,
          actorKind: source?.entityKind ?? (damage.sourceUnknown ? 'unknown' : null),
          actorFaction: sourceFaction,
          victimType: target?.type ?? null,
          victimKind: target?.entityKind ?? null,
          victimFaction: targetFaction,
          mechanism: damage.mechanism ?? 'unknown',
          hpLost: 0,
          hpLostKnown: true,
          shieldAbsorbed: 0,
          shieldAbsorbedKnown: true,
        }, hpLost);
        const damageKey = JSON.stringify([
          turn,
          phase,
          source?.type ?? null,
          source?.entityKind ?? (damage.sourceUnknown ? 'unknown' : null),
          sourceFaction,
          target?.type ?? null,
          target?.entityKind ?? null,
          targetFaction,
          damage.mechanism ?? 'unknown',
        ]);
        const groupedDamage = damageByActorAndVictim.get(damageKey);
        if (groupedDamage) {
          if (typeof damage.hpLost !== 'number') groupedDamage.hpLostKnown = false;
          if (typeof damage.shieldAbsorbed === 'number') {
            groupedDamage.shieldAbsorbed = Number(groupedDamage.shieldAbsorbed ?? 0) + damage.shieldAbsorbed;
          } else {
            groupedDamage.shieldAbsorbedKnown = false;
          }
        }
      }

      const exits = Array.isArray(payload.exits) ? payload.exits as Record<string, unknown>[] : [];
      for (const exit of exits) {
        const faction = exit.faction ?? null;
        const creditedSource = exit.creditedSource && typeof exit.creditedSource === 'object'
          ? exit.creditedSource as Record<string, unknown>
          : null;
        const cause = String(exit.cause ?? 'unknown');
        const exitKind = String(exit.exitKind ?? 'unknown-exit');
        if (exitKind === 'death' && faction === 'ENEMY' && exit.credited === true && creditedSource?.faction === 'PLAYER') {
          summary.creditedPlayerKills += 1;
        } else if (exitKind === 'death' && faction === 'ENEMY' && exit.credited !== true) {
          summary.uncreditedEnemyKills += 1;
        }
        if (faction === 'PLAYER' && exitKind === 'death') {
          summary.playerUnitLosses += 1;
          summary.playerUnitLossesByPhase[event.phase] =
            (summary.playerUnitLossesByPhase[event.phase] ?? 0) + 1;
        }
        if (faction === 'PLAYER' && exitKind !== 'death') {
          summary.playerUnitExitsByPhase[event.phase] = (summary.playerUnitExitsByPhase[event.phase] ?? 0) + 1;
        }
        const keyParts = [turn, event.phase, exit.type ?? null, faction, cause, exitKind, creditedSource?.type ?? null, creditedSource?.entityKind ?? null];
        const initial = {
          turn,
          phase: event.phase,
          victimType: exit.type ?? null,
          victimFaction: faction,
          cause,
          exitKind,
          creditedSourceType: creditedSource?.type ?? null,
          creditedSourceKind: creditedSource?.entityKind ?? null,
          credited: exit.credited === true,
          count: 0,
        };
        const key = JSON.stringify(keyParts);
        const row = exitsByVictim.get(key) ?? initial;
        row.count = Number(row.count) + 1;
        exitsByVictim.set(key, row);
      }
      if (Array.isArray(payload.buildingExits)) {
        for (const exit of payload.buildingExits as Record<string, unknown>[]) {
          const creditedSource = exit.creditedSource && typeof exit.creditedSource === 'object'
            ? exit.creditedSource as Record<string, unknown>
            : null;
          buildingExits.push({
            turn,
            phase: event.phase,
            buildingId: exit.id ?? null,
            buildingType: exit.type ?? null,
            faction: exit.faction ?? null,
            cause: exit.cause ?? 'unknown',
            creditedSourceType: creditedSource?.type ?? null,
            creditedSourceKind: creditedSource?.entityKind ?? null,
            creditedSourceUnknown: !creditedSource,
          });
        }
      }
    }
  }

  const boundaries = segments
    .flatMap((segment) => segment.boundaries.map((boundary) => ({
      turn: boundary.turn,
      phase: boundary.phase,
      stateToken: boundary.stateToken,
      snapshotRole: boundary.snapshotRole ?? null,
      checkpointKind: boundary.checkpointKind ?? null,
      lastCommittedEventSequence: boundary.lastCommittedEventSequence,
      gameStats: boundary.state.gameStats as Stats | undefined,
      resources: boundary.state.resources as { iron?: number; wood?: number } | undefined,
      crystals: typeof boundary.state.arcaneCrystals === 'number' ? boundary.state.arcaneCrystals : undefined,
      recruitmentSnapshotStatus: boundary.state.recruitmentSnapshot
        && typeof boundary.state.recruitmentSnapshot === 'object'
        ? (boundary.state.recruitmentSnapshot as Record<string, unknown>).snapshotStatus ?? 'observed'
        : 'unavailable',
      recruitmentSnapshot: boundary.state.recruitmentSnapshot ?? null,
    })))
    .filter((boundary) => boundary.gameStats)
    .sort((left, right) =>
      left.lastCommittedEventSequence - right.lastCommittedEventSequence || left.turn - right.turn,
    );
  const latestCheckpoint = checkpoint?.verified
    ? boundaries.find((boundary) => boundary.stateToken === checkpoint.checkpointId) ?? null
    : null;
  const resourceBaseline = [...boundaries]
    .reverse()
    .find((boundary) =>
      boundary.snapshotRole === 'recording-baseline' &&
      !!latestCheckpoint &&
      boundary.lastCommittedEventSequence <= latestCheckpoint.lastCommittedEventSequence,
    ) ?? null;
  const baseline = [...boundaries]
    .reverse()
    .find((boundary) =>
      boundary.snapshotRole === 'recording-baseline' &&
      !!latestCheckpoint &&
      boundary.lastCommittedEventSequence <= latestCheckpoint.lastCommittedEventSequence,
    ) ?? null;
  const allObservedCountersComplete = legacyCounterObservationCount > 0
    && !!baseline
    && !!latestCheckpoint
    && checkpoint?.verified === true
    && segments.length > 0
    && segments.every((segment) =>
      segment.schemaVersion >= GAMEPLAY_TRACE_SCHEMA_VERSION
      && segment.coverage.player === 'complete'
      && segment.coverage.enemy === 'complete'
      && segment.coverage.transition === 'complete',
    )
    && (() => {
      const observedTurns = new Set(segments.map((segment) => segment.turn));
      for (let turn = baseline.turn; turn <= latestCheckpoint.turn; turn += 1) {
        if (!observedTurns.has(turn)) return false;
      }
      return true;
    })();
  const intervalEventDelta: Stats = { unitsKilled: 0, unitsLost: 0, damageDealt: 0, damageReceived: 0 };
  if (baseline && latestCheckpoint) {
    for (const entry of legacyDeltasBySequence) {
      if (
        entry.sequence > baseline.lastCommittedEventSequence &&
        entry.sequence <= latestCheckpoint.lastCommittedEventSequence
      ) {
        addNumber(intervalEventDelta, entry.delta);
      }
    }
  }
  const intervalDelta = baseline && latestCheckpoint
    ? {
      unitsKilled: latestCheckpoint.gameStats!.unitsKilled - baseline.gameStats!.unitsKilled,
      unitsLost: latestCheckpoint.gameStats!.unitsLost - baseline.gameStats!.unitsLost,
      damageDealt: latestCheckpoint.gameStats!.damageDealt - baseline.gameStats!.damageDealt,
      damageReceived: latestCheckpoint.gameStats!.damageReceived - baseline.gameStats!.damageReceived,
    }
    : null;
  const canonicalPaidRecruitmentEvents = baseline && latestCheckpoint
    ? paidRecruitments.filter((entry) =>
      entry.sequence > baseline.lastCommittedEventSequence &&
      entry.sequence <= latestCheckpoint.lastCommittedEventSequence)
    : null;
  const legacyUnitsRecruitedDelta = baseline && latestCheckpoint
    && typeof (baseline.gameStats as Record<string, unknown> | undefined)?.unitsRecruited === 'number'
    && typeof (latestCheckpoint.gameStats as Record<string, unknown> | undefined)?.unitsRecruited === 'number'
    ? (latestCheckpoint.gameStats as Record<string, number>).unitsRecruited
      - (baseline.gameStats as Record<string, number>).unitsRecruited
    : null;
  const canonicalPaidRecruitmentCount = canonicalPaidRecruitmentEvents?.length ?? null;
  const recruitmentCountDiscrepancy = canonicalPaidRecruitmentCount !== null && legacyUnitsRecruitedDelta !== null
    ? canonicalPaidRecruitmentCount - legacyUnitsRecruitedDelta
    : null;
  const resourcesByTurn = new Map<string, Record<string, unknown>>();
  for (const transaction of resourceTransactions) {
    const key = JSON.stringify([
      transaction.turn,
      transaction.phase,
      transaction.resource,
      transaction.source,
      transaction.entityId ?? null,
      transaction.entityKind ?? null,
    ]);
    const row = resourcesByTurn.get(key) ?? {
      turn: transaction.turn,
      phase: transaction.phase,
      resource: transaction.resource,
      source: transaction.source,
      entityId: transaction.entityId ?? null,
      entityKind: transaction.entityKind ?? null,
      amount: 0,
      positiveIncome: 0,
      negativeOutflow: 0,
      upkeepDue: 0,
      upkeepPaid: 0,
      upkeepUnpaid: 0,
    };
    const amount = typeof transaction.amount === 'number' ? transaction.amount : 0;
    row.amount = Number(row.amount) + amount;
    if (amount > 0) row.positiveIncome = Number(row.positiveIncome) + amount;
    if (amount < 0) row.negativeOutflow = Number(row.negativeOutflow) + Math.abs(amount);
    for (const field of ['upkeepDue', 'upkeepPaid', 'upkeepUnpaid'] as const) {
      if (typeof transaction[field] === 'number') row[field] = Number(row[field]) + transaction[field]!;
    }
    resourcesByTurn.set(key, row);
  }
  const resourceNames = ['IRON', 'WOOD', 'CRYSTALS'] as const;
  const resourceBalance = Object.fromEntries(resourceNames.map((resource) => {
    const stockAt = (boundary: typeof latestCheckpoint): number | null => {
      if (!boundary) return null;
      if (resource === 'CRYSTALS') return typeof boundary.crystals === 'number' ? boundary.crystals : null;
      const value = boundary.resources?.[resource.toLowerCase() as 'iron' | 'wood'];
      return typeof value === 'number' ? value : null;
    };
    const opening = stockAt(resourceBaseline);
    const closing = stockAt(latestCheckpoint);
    const signedTransactions = resourceTransactions
      .filter((entry) =>
        entry.resource === resource &&
        !!resourceBaseline &&
        !!latestCheckpoint &&
        entry.sequence > resourceBaseline.lastCommittedEventSequence &&
        entry.sequence <= latestCheckpoint.lastCommittedEventSequence,
      )
      .reduce((sum, entry) => sum + (typeof entry.amount === 'number' ? entry.amount : 0), 0);
    return [resource, {
      openingStock: opening,
      signedTransactions,
      closingStock: closing,
      balanceDiscrepancy: opening !== null && closing !== null ? opening + signedTransactions - closing : null,
      reconciliationStatus: opening !== null && closing !== null
        ? opening + signedTransactions === closing ? 'balanced' : 'discrepancy'
        : 'unavailable',
    }];
  }));
  return {
    perTurn: [...perTurn.values()].sort((a, b) => a.turn - b.turn),
    damageByActorAndVictim: [...damageByActorAndVictim.values()],
    exitsByVictim: [...exitsByVictim.values()],
    buildingExits,
    legacyGameStats: {
      eventDeltas: baseline && latestCheckpoint ? intervalEventDelta : null,
      allObservedEventDeltas: legacyCounterObservationCount > 0 ? legacyTotal : null,
      allObservedEventDeltasObservationCount: legacyCounterObservationCount,
      allObservedEventDeltasCoverage: legacyCounterObservationCount === 0
        ? 'unavailable'
        : allObservedCountersComplete ? 'complete' : 'partial',
      allObservedEventDeltasCampaignTotal: allObservedCountersComplete,
      recordingBaseline: baseline,
      latestCheckpoint,
      boundaryDelta: intervalDelta,
      comparisonStatus: baseline && latestCheckpoint ? 'observed-boundary-delta' : 'baseline-unavailable',
    },
    recruitmentLedger: {
      paidRecruitments,
      reconciliation: {
        status: canonicalPaidRecruitmentCount === null || legacyUnitsRecruitedDelta === null
          ? 'baseline-or-checkpoint-unavailable'
          : recruitmentCountDiscrepancy === 0
            ? 'matched'
            : 'discrepancy',
        canonicalPaidRecruitmentCount,
        legacyUnitsRecruitedDelta,
        discrepancy: recruitmentCountDiscrepancy,
        recordingBaseline: baseline,
        latestCheckpoint,
        discrepancyPolicy: 'Discrepancies remain visible and are not corrected or inferred away.',
      },
    },
    resourceLedger: {
      schemaVersion: RESOURCE_LEDGER_SCHEMA_VERSION,
      reconciliationCoverage: resourceBaseline && latestCheckpoint ? 'observed-boundary-interval' : 'baseline-or-checkpoint-unavailable',
      recordingBaseline: resourceBaseline,
      latestCheckpoint,
      transactions: resourceTransactions,
      observedTurns: resourceObservedTurns,
      zeroIncomeTurns: resourceObservedTurns.filter((entry) =>
        !resourceTransactions.some((transaction) =>
          transaction.turn === entry.turn &&
          typeof transaction.amount === 'number' &&
          transaction.amount > 0,
        ),
      ),
      coverage: 'turns listed in observedTurns have committed resource accounting; absent turns remain uncovered',
      perTurnSourcePhase: [...resourcesByTurn.values()],
      commitDiscrepancies: resourceCommitDiscrepancies,
      reconciliation: resourceBalance,
      discrepancyPolicy: 'Discrepancies remain visible; no balancing entries are synthesized.',
    },
  };
}

function buildGameplayValidation(
  segments: Awaited<ReturnType<typeof readRun>>['gameplaySegments'],
  coverageIntervals: Record<string, unknown>[],
  ledgerSummary: ReturnType<typeof buildGameplayLedgerSummary>,
  checkpoint: Awaited<ReturnType<typeof getSlotCheckpoint>>,
  mode: TraceExportMode,
  meta: AiTraceMeta,
  unitRegistry: AiTraceUnitIdentity[],
) {
  const sequencedEvents = segments.flatMap((segment) => segment.events.map((event) => ({
    ...event,
    turn: segment.turn,
    segmentSchemaVersion: segment.schemaVersion,
    segmentCoverage: segment.coverage,
  }))).sort((a, b) => a.sequence - b.sequence);
  const ledgerEvents = sequencedEvents.filter((event) => event.kind === 'GAMEPLAY_LEDGER');
  const rowsFor = (field: string): Array<Record<string, unknown>> => ledgerEvents.flatMap((event) =>
    Array.isArray(event.payload[field])
      ? event.payload[field] as Array<Record<string, unknown>>
      : [],
  );
  const exits = rowsFor('exits');
  const deaths = exits.filter((exit) => exit.exitKind === 'death');
  const acquisitions = rowsFor('acquisitions');
  const paidRecruitments = acquisitions.filter((acquisition) => acquisition.acquisitionKind === 'PAID_RECRUITMENT');
  const actionRows = ledgerEvents.flatMap((event) =>
    event.payload.action && typeof event.payload.action === 'object'
      ? [event.payload.action as Record<string, unknown>]
      : [],
  );
  const actionsById = new Map<string, number>();
  for (const action of actionRows) {
    if (typeof action.actionId !== 'string') continue;
    actionsById.set(action.actionId, (actionsById.get(action.actionId) ?? 0) + 1);
  }
  const damageRows = rowsFor('damage');
  const knownDamageRows = damageRows.filter((damage) =>
    damage.actualHpDeltaKnown === true && typeof damage.hpLost === 'number',
  );
  const unknownDamageRows = damageRows.filter((damage) =>
    damage.actualHpDeltaKnown !== true || typeof damage.hpLost !== 'number',
  );
  const newFormatDeaths = ledgerEvents
    .filter((event) => event.segmentSchemaVersion >= GAMEPLAY_TRACE_SCHEMA_VERSION)
    .flatMap((event) => Array.isArray(event.payload.exits)
      ? event.payload.exits as Array<Record<string, unknown>>
      : [])
    .filter((exit) => exit.exitKind === 'death');
  const unresolvedNewDeaths = newFormatDeaths.filter((exit) =>
    typeof exit.type !== 'string' || exit.type.trim().length === 0 ||
    typeof exit.faction !== 'string' || exit.faction.trim().length === 0,
  );

  const rosterBoundaries = segments.flatMap((segment) => segment.boundaries.map((boundary) => ({
    ...boundary,
    segmentCoverage: segment.coverage,
    segmentSchemaVersion: segment.schemaVersion,
    turn: boundary.turn,
  })))
    .filter((boundary) => Array.isArray(boundary.state.units))
    .sort((a, b) =>
      a.lastCommittedEventSequence - b.lastCommittedEventSequence || a.turn - b.turn,
    );
  const uniqueRosterBoundaries = rosterBoundaries.filter((boundary, index, all) =>
    all.findIndex((entry) => entry.stateToken === boundary.stateToken) === index,
  );
  const rosterComparisons: Array<Record<string, unknown>> = [];
  const activeRosterIdentityGaps = uniqueRosterBoundaries.flatMap((boundary) =>
    (boundary.state.units as Array<Record<string, unknown>>).flatMap((unit, index) =>
      typeof unit.id !== 'string' || unit.id.trim().length === 0 ||
      typeof unit.type !== 'string' || unit.type.trim().length === 0 ||
      typeof unit.faction !== 'string' || unit.faction.trim().length === 0
        ? [{
          turn: boundary.turn,
          stateToken: boundary.stateToken,
          index,
          idKnown: typeof unit.id === 'string' && unit.id.trim().length > 0,
          typeKnown: typeof unit.type === 'string' && unit.type.trim().length > 0,
          factionKnown: typeof unit.faction === 'string' && unit.faction.trim().length > 0,
        }]
        : [],
    ),
  );
  for (let index = 1; index < uniqueRosterBoundaries.length; index += 1) {
    const previous = uniqueRosterBoundaries[index - 1];
    const current = uniqueRosterBoundaries[index];
    const previousUnits = new Map((previous.state.units as Array<Record<string, unknown>>)
      .filter((unit) => typeof unit.id === 'string').map((unit) => [unit.id as string, unit]));
    const currentUnits = new Map((current.state.units as Array<Record<string, unknown>>)
      .filter((unit) => typeof unit.id === 'string').map((unit) => [unit.id as string, unit]));
    const intervalEvents = ledgerEvents.filter((event) =>
      event.sequence > previous.lastCommittedEventSequence &&
      event.sequence <= current.lastCommittedEventSequence,
    );
    const intervalEntries = (field: string): Array<Record<string, unknown>> => intervalEvents.flatMap((event) =>
      Array.isArray(event.payload[field]) ? event.payload[field] as Array<Record<string, unknown>> : [],
    );
    const intervalAcquisitions = intervalEntries('acquisitions');
    const intervalExits = intervalEntries('exits');
    const intervalFactionChanges = intervalEntries('factionChanges');
    const acquisitionIds = new Set(intervalAcquisitions.map((entry) => entry.id).filter((id): id is string => typeof id === 'string'));
    const exitIds = new Set(intervalExits.map((entry) => entry.id).filter((id): id is string => typeof id === 'string'));
    const factionChangeIds = new Set(intervalFactionChanges.map((entry) => entry.id).filter((id): id is string => typeof id === 'string'));
    const addedIds = [...currentUnits.keys()].filter((id) => !previousUnits.has(id));
    const removedIds = [...previousUnits.keys()].filter((id) => !currentUnits.has(id));
    const missingAcquisitionIds = addedIds.filter((id) => !acquisitionIds.has(id));
    const missingExitIds = removedIds.filter((id) => !exitIds.has(id));
    const falseDeathIds = intervalExits
      .filter((exit) => exit.exitKind === 'death' && currentUnits.has(String(exit.id)))
      .map((exit) => String(exit.id));
    const untrackedFactionChangeIds = [...currentUnits.keys()].filter((id) => {
      const before = previousUnits.get(id);
      const after = currentUnits.get(id);
      return before && after && before.faction !== after.faction && !factionChangeIds.has(id);
    });
    const typeChangeIds = [...currentUnits.keys()].filter((id) => {
      const before = previousUnits.get(id);
      const after = currentUnits.get(id);
      return before && after && before.type !== after.type;
    });
    const untrackedTypeChangeIds = typeChangeIds.filter((id) =>
      !intervalExits.some((exit) => exit.id === id && exit.exitKind === 'replacement') ||
      !intervalAcquisitions.some((entry) => entry.id === id && entry.acquisitionKind === 'REPLACEMENT'),
    );
    const isComplete = [previous.segmentCoverage, current.segmentCoverage].every((coverage) =>
      coverage.player === 'complete' && coverage.enemy === 'complete' && coverage.transition === 'complete',
    ) && previous.segmentSchemaVersion >= GAMEPLAY_TRACE_SCHEMA_VERSION &&
      current.segmentSchemaVersion >= GAMEPLAY_TRACE_SCHEMA_VERSION;
    const discrepancies = [
      ...missingAcquisitionIds.map((id) => ({ kind: 'unrecorded-acquisition', id })),
      ...missingExitIds.map((id) => ({ kind: 'unclassified-exit', id })),
      ...falseDeathIds.map((id) => ({ kind: 'death-of-survivor', id })),
      ...untrackedFactionChangeIds.map((id) => ({ kind: 'unrecorded-faction-change', id })),
      ...untrackedTypeChangeIds.map((id) => ({ kind: 'unrecorded-type-change', id })),
      ...intervalAcquisitions
        .filter((entry) => typeof entry.id === 'string' && !currentUnits.has(entry.id) && !exitIds.has(entry.id))
        .map((entry) => ({ kind: 'acquired-and-absent-without-exit', id: entry.id })),
    ];
    rosterComparisons.push({
      from: { turn: previous.turn, stateToken: previous.stateToken },
      to: { turn: current.turn, stateToken: current.stateToken },
      status: !isComplete ? 'unavailable-incomplete-coverage' : discrepancies.length > 0 ? 'discrepancy' : 'matched',
      previousRosterCount: previousUnits.size,
      currentRosterCount: currentUnits.size,
      addedIds,
      removedIds,
      acquisitionEventCount: intervalAcquisitions.length,
      exitEventCount: intervalExits.length,
      discrepancies,
    });
  }
  const completeCoverageTurns = coverageIntervals.filter((interval) =>
    interval.player === 'complete' && interval.enemy === 'complete' && interval.transition === 'complete',
  ).map((interval) => interval.turn);
  const incompleteCoverageTurns = coverageIntervals
    .filter((interval) =>
      interval.player !== 'complete' || interval.enemy !== 'complete' || interval.transition !== 'complete',
    )
    .map((interval) => ({
      turn: interval.turn,
      player: interval.player,
      enemy: interval.enemy,
      transition: interval.transition,
      reasons: interval.reasons,
    }));
  const recruitmentCosts = paidRecruitments.reduce<{ iron: number; wood: number; crystals: number }>((total, acquisition) => {
    const actualCost = acquisition.actualCost && typeof acquisition.actualCost === 'object'
      ? acquisition.actualCost as Record<string, unknown>
      : {};
    for (const resource of ['iron', 'wood', 'crystals'] as const) {
      if (typeof actualCost[resource] === 'number') total[resource] += actualCost[resource] as number;
    }
    return total;
  }, { iron: 0, wood: 0, crystals: 0 });
  const acquisitionKinds = Object.fromEntries([...new Set(acquisitions.map((entry) => String(entry.acquisitionKind ?? 'UNKNOWN')))]
    .map((kind) => [kind, acquisitions.filter((entry) => String(entry.acquisitionKind ?? 'UNKNOWN') === kind).length]));
  const checkpointBoundary = segments
    .flatMap((segment) => segment.boundaries)
    .find((boundary) => boundary.stateToken === checkpoint?.checkpointId) ?? null;
  const boundaryResourceResiduals: Array<Record<string, unknown>> = [];
  for (let index = 1; index < uniqueRosterBoundaries.length; index += 1) {
    const previous = uniqueRosterBoundaries[index - 1];
    const current = uniqueRosterBoundaries[index];
    const intervalEvents = ledgerEvents.filter((event) =>
      event.sequence > previous.lastCommittedEventSequence &&
      event.sequence <= current.lastCommittedEventSequence,
    );
    const covered = [previous.segmentCoverage, current.segmentCoverage].every((coverage) =>
      coverage.player === 'complete' && coverage.enemy === 'complete' && coverage.transition === 'complete',
    ) && previous.segmentSchemaVersion >= GAMEPLAY_TRACE_SCHEMA_VERSION &&
      current.segmentSchemaVersion >= GAMEPLAY_TRACE_SCHEMA_VERSION;
    for (const resource of ['IRON', 'WOOD', 'CRYSTALS'] as const) {
      const opening = resource === 'CRYSTALS'
        ? (typeof previous.state.arcaneCrystals === 'number' ? previous.state.arcaneCrystals : null)
        : (previous.state.resources as Record<string, unknown> | undefined)?.[resource.toLowerCase()];
      const closing = resource === 'CRYSTALS'
        ? (typeof current.state.arcaneCrystals === 'number' ? current.state.arcaneCrystals : null)
        : (current.state.resources as Record<string, unknown> | undefined)?.[resource.toLowerCase()];
      const transactions = intervalEvents.flatMap((event) =>
        Array.isArray(event.payload.resourceTransactions)
          ? event.payload.resourceTransactions as Array<Record<string, unknown>>
          : [],
      ).filter((transaction) => transaction.resource === resource);
      const signedTransactions = transactions.reduce((sum, transaction) =>
        sum + (typeof transaction.amount === 'number' ? transaction.amount : 0), 0);
      const residual = typeof opening === 'number' && typeof closing === 'number'
        ? opening + signedTransactions - closing
        : null;
      boundaryResourceResiduals.push({
        fromTurn: previous.turn,
        toTurn: current.turn,
        resource,
        openingStock: typeof opening === 'number' ? opening : null,
        signedTransactions,
        closingStock: typeof closing === 'number' ? closing : null,
        residual,
        status: !covered || residual === null ? 'unavailable' : residual === 0 ? 'balanced' : 'discrepancy',
      });
    }
  }
  const missingHistoricalIdentities = unitRegistry.filter((identity) =>
    identity.type === null || identity.faction === null,
  );
  const rewindHistory = meta.gameplayRewindHistory ?? [];
  const hasOlderGameplaySchema = segments.some((segment) =>
    segment.schemaVersion < GAMEPLAY_TRACE_SCHEMA_VERSION,
  );
  const terminalBoundary = [...uniqueRosterBoundaries].reverse().find((boundary) =>
    boundary.gamePhase === 'GAME_OVER' || boundary.gamePhase === 'VICTORY',
  );
  const checkpointMatched = checkpoint?.verified === true
    && typeof checkpoint.checkpointId === 'string'
    && checkpoint.checkpointId.length > 0
    && checkpoint.runId === meta.runId
    && !!checkpointBoundary
    && checkpointBoundary.stateToken === checkpoint.checkpointId
    && checkpointBoundary.turn === checkpoint.turn
    && checkpointBoundary.lastCommittedEventSequence === checkpoint.lastCommittedEventSequence;
  const completeCoverageObserved = coverageIntervals.length > 0 &&
    incompleteCoverageTurns.length === 0 &&
    segments.length > 0 &&
    !meta.gameplayCapped &&
    segments.every((segment) =>
      segment.schemaVersion >= GAMEPLAY_TRACE_SCHEMA_VERSION &&
      segment.coverage.enabled &&
      !Object.values(segment.coverage).some((value) => value === 'capped'),
    ) &&
    rosterComparisons.length > 0 &&
    rosterComparisons.every((comparison) => comparison.status !== 'unavailable-incomplete-coverage');
  const historicalGameplayUnavailable = segments.length === 0
    || hasOlderGameplaySchema
    || coverageIntervals.some((interval) =>
      interval.player !== 'complete'
      || interval.enemy !== 'complete'
      || interval.transition !== 'complete',
    );
  const ledgerBalanceMismatch = Object.values(ledgerSummary.resourceLedger.reconciliation)
    .some((balance) => balance.reconciliationStatus === 'discrepancy');
  const hasHardDiscrepancy =
    rosterComparisons.some((comparison) => comparison.status === 'discrepancy') ||
    unresolvedNewDeaths.length > 0 ||
    [...actionsById.values()].some((count) => count > 1) ||
    ledgerSummary.resourceLedger.commitDiscrepancies.length > 0 ||
    ledgerBalanceMismatch ||
    boundaryResourceResiduals.some((residual) => residual.status === 'discrepancy') ||
    ledgerSummary.recruitmentLedger.reconciliation.status === 'discrepancy';

  const currentSchemaSegments = segments.filter((segment) =>
    segment.schemaVersion >= GAMEPLAY_TRACE_SCHEMA_VERSION,
  );
  const currentSchemaEvents = currentSchemaSegments.flatMap((segment) =>
    segment.events.map((event) => ({ ...event, turn: segment.turn })),
  );
  const duplicateValues = (values: string[]): string[] => {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const value of values) {
      if (seen.has(value)) duplicates.add(value);
      else seen.add(value);
    }
    return [...duplicates];
  };
  const isNonEmptyString = (value: unknown): value is string =>
    typeof value === 'string' && value.trim().length > 0;
  const stableSignature = (value: unknown): string => {
    const normalize = (entry: unknown): unknown => {
      if (Array.isArray(entry)) return entry.map(normalize);
      if (entry && typeof entry === 'object') {
        return Object.fromEntries(Object.entries(entry)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, nested]) => [key, normalize(nested)]));
      }
      return entry;
    };
    return JSON.stringify(normalize(value)) ?? 'undefined';
  };
  const identityIssues: Array<Record<string, unknown>> = [];
  const referenceIssues: Array<Record<string, unknown>> = [];
  const attributionIssues: Array<Record<string, unknown>> = [];
  const sourceReferences: Array<{ event: typeof currentSchemaEvents[number]; collection: string; entityId: string }> = [];
  const duplicateOutcomeIssues: Array<Record<string, unknown>> = [];
  const knownResourceSources = new Set([
    'BASE_PRODUCTION', 'KILN_BONUS', 'LUMBER_MILL_BONUS', 'TECH_PRODUCTION', 'FLAT_INCOME',
    'BUILDING_UPKEEP', 'UNIT_UPKEEP', 'SPECIALIST_UPKEEP', 'RECRUITMENT',
    'CONSTRUCTION', 'TECH', 'SPELL_CAST', 'MARKET', 'MARKET_SPECIALIST',
    'MARKET_RESTOCK', 'RESONANCE', 'ECHO_WARDEN', 'GRAVE_HARVEST',
    'CRYSTAL_TOWER_KILL', 'EMBER_DEMON_KILL', 'STRONGHOLD_CAPTURE',
    'LAVA_CONSUMPTION', 'CAVE_SPECIALIST_ROBBERY', 'GARGOYLE_RAISE', 'DEBUG',
    'UNCLASSIFIED_SOURCE', 'UNCLASSIFIED_SINK',
  ]);
  for (const segment of currentSchemaSegments) {
    for (const boundary of segment.boundaries) {
      for (const group of ['units', 'buildings'] as const) {
        const entries = boundary.state[group];
        if (!Array.isArray(entries)) continue;
        const seenIds = new Set<string>();
        (entries as Array<Record<string, unknown>>).forEach((entry, index) => {
          const requiredFields = group === 'units' ? ['id', 'type', 'faction'] : ['id', 'type'];
          for (const field of requiredFields) {
            if (!isNonEmptyString(entry[field])) {
              identityIssues.push({
                turn: boundary.turn,
                stateToken: boundary.stateToken,
                collection: `boundary.${group}`,
                index,
                entityId: entry.id ?? null,
                field,
                reason: 'missing-or-blank',
              });
            }
          }
          if (group === 'units' && isNonEmptyString(entry.faction) &&
            entry.faction !== 'PLAYER' && entry.faction !== 'ENEMY') {
            identityIssues.push({
              turn: boundary.turn,
              stateToken: boundary.stateToken,
              collection: 'boundary.units',
              index,
              entityId: entry.id ?? null,
              field: 'faction',
              reason: 'invalid-faction',
            });
          }
          if (group === 'units' && isNonEmptyString(entry.type) &&
            !Object.hasOwn(UNIT_DEFINITIONS, entry.type)) {
            identityIssues.push({
              turn: boundary.turn,
              stateToken: boundary.stateToken,
              collection: 'boundary.units',
              index,
              entityId: entry.id ?? null,
              field: 'type',
              reason: 'invalid-unit-type',
            });
          }
          if (isNonEmptyString(entry.id)) {
            if (seenIds.has(entry.id)) {
              identityIssues.push({
                turn: boundary.turn,
                stateToken: boundary.stateToken,
                collection: `boundary.${group}`,
                index,
                entityId: entry.id,
                field: 'id',
                reason: 'duplicate-entity-id-in-snapshot',
              });
            }
            seenIds.add(entry.id);
          }
        });
      }
    }
  }
  for (const event of currentSchemaEvents) {
    for (const field of ['id', 'commitId'] as const) {
      if (!isNonEmptyString(event[field])) {
        identityIssues.push({ turn: event.turn, eventId: event.id ?? null, field, reason: 'missing-or-blank' });
      }
    }
    if (!Number.isSafeInteger(event.sequence) || event.sequence < 1) {
      identityIssues.push({
        turn: event.turn,
        eventId: event.id ?? null,
        field: 'sequence',
        reason: 'invalid-event-sequence',
      });
    }
    if (!['PLAYER', 'ENEMY', 'TRANSITION'].includes(event.phase)) {
      identityIssues.push({
        turn: event.turn,
        eventId: event.id ?? null,
        field: 'phase',
        reason: 'invalid-event-phase',
      });
    }
    if (!isNonEmptyString(event.kind)) {
      identityIssues.push({
        turn: event.turn,
        eventId: event.id ?? null,
        field: 'kind',
        reason: 'missing-or-blank',
      });
    }
    const payload = event.payload as Record<string, unknown>;
    const checkIdentity = (
      entry: Record<string, unknown>,
      collection: string,
      index: number,
      requiredFields: string[],
      turn: number,
    ) => {
      for (const field of requiredFields) {
        if (!isNonEmptyString(entry[field])) {
          identityIssues.push({
            turn: event.turn,
            eventId: event.id,
            collection,
            index,
            entityId: entry.id ?? null,
            field,
            reason: 'missing-or-blank',
          });
        }
      }
      if (requiredFields.includes('faction') && isNonEmptyString(entry.faction) &&
        entry.faction !== 'PLAYER' && entry.faction !== 'ENEMY') {
        identityIssues.push({
          turn,
          eventId: event.id,
          collection,
          index,
          entityId: entry.id ?? null,
          field: 'faction',
          reason: 'invalid-faction',
        });
      }
      if (requiredFields.includes('type') && isNonEmptyString(entry.type) &&
        collection !== 'buildingExits' && collection !== 'buildingDamage.target' &&
        collection !== 'buildingDamage.source' && !Object.hasOwn(UNIT_DEFINITIONS, entry.type)) {
        identityIssues.push({
          turn,
          eventId: event.id,
          collection,
          index,
          entityId: entry.id ?? null,
          field: 'type',
          reason: 'invalid-unit-type',
        });
      }
    };
    const checkRows = (
      field: string,
      requiredFields: string[],
    ): Array<Record<string, unknown>> => {
      const values = Array.isArray(payload[field]) ? payload[field] as Array<Record<string, unknown>> : [];
      values.forEach((entry, index) => checkIdentity(entry, field, index, requiredFields, event.turn));
      const seen = new Set<string>();
      values.forEach((entry, index) => {
        const signature = stableSignature(entry);
        if (seen.has(signature)) {
          duplicateOutcomeIssues.push({
            turn: event.turn,
            eventId: event.id,
            collection: field,
            index,
            entityId: entry.id ?? null,
            status: 'mismatch',
            reason: 'duplicate-identical-outcome-row',
          });
        }
        seen.add(signature);
      });
      return values;
    };
    const damageRows = Array.isArray(payload.damage) ? payload.damage as Array<Record<string, unknown>> : [];
    const seenDamageRows = new Set<string>();
    damageRows.forEach((damage, index) => {
      const signature = stableSignature(damage);
      if (seenDamageRows.has(signature)) {
        duplicateOutcomeIssues.push({
          turn: event.turn,
          eventId: event.id,
          collection: 'damage',
          index,
          entityId: (damage.target as Record<string, unknown> | undefined)?.id ?? null,
          status: 'unverified',
          reason: 'identical-damage-row-without-outcome-id-may-represent-multiple-hits',
        });
      }
      seenDamageRows.add(signature);
      const target = damage.target && typeof damage.target === 'object'
        ? damage.target as Record<string, unknown>
        : {};
      checkIdentity(target, 'damage.target', index, ['id', 'type', 'faction'], event.turn);
      const source = damage.source && typeof damage.source === 'object'
        ? damage.source as Record<string, unknown>
        : null;
      if (source) {
        checkIdentity(source, 'damage.source', index, ['id', 'type', 'faction'], event.turn);
        if (damage.sourceUnknown === true) {
          attributionIssues.push({
            turn: event.turn,
            eventId: event.id,
            entityId: source.id ?? null,
            status: 'mismatch',
            reason: 'source-identity-present-but-marked-unknown',
          });
        }
        if (!isNonEmptyString(source.id) || !isNonEmptyString(source.type) ||
          !isNonEmptyString(source.faction)) {
          attributionIssues.push({
            turn: event.turn,
            eventId: event.id,
            entityId: source.id ?? null,
            status: 'mismatch',
            reason: 'source-identity-incomplete',
          });
        }
        if (isNonEmptyString(source.id)) {
          sourceReferences.push({ event, collection: 'damage.source', entityId: source.id });
        }
      } else if (damage.sourceUnknown !== true) {
        attributionIssues.push({
          turn: event.turn,
          eventId: event.id,
          entityId: target.id ?? null,
          status: 'mismatch',
          reason: 'source-omitted-without-unknown-marker',
        });
      } else {
        attributionIssues.push({
          turn: event.turn,
          eventId: event.id,
          entityId: target.id ?? null,
          status: 'unverified',
          reason: 'source-explicitly-unknown',
        });
      }
    });
    const exitRows = checkRows('exits', ['id', 'type', 'faction']);
    checkRows('acquisitions', ['id', 'type', 'faction']);
    const factionChangeRows = checkRows('factionChanges', ['id', 'type', 'fromFaction', 'toFaction']);
    factionChangeRows.forEach((entry, index) => {
      for (const field of ['fromFaction', 'toFaction'] as const) {
        if (isNonEmptyString(entry[field]) && entry[field] !== 'PLAYER' && entry[field] !== 'ENEMY') {
          identityIssues.push({
            turn: event.turn,
            eventId: event.id,
            collection: 'factionChanges',
            index,
            entityId: entry.id ?? null,
            field,
            reason: 'invalid-faction',
          });
        }
      }
    });
    const buildingDamageRows = Array.isArray(payload.buildingDamage)
      ? payload.buildingDamage as Array<Record<string, unknown>> : [];
    const seenBuildingDamageRows = new Set<string>();
    buildingDamageRows.forEach((damage, index) => {
      const signature = stableSignature(damage);
      if (seenBuildingDamageRows.has(signature)) {
        duplicateOutcomeIssues.push({
          turn: event.turn,
          eventId: event.id,
          collection: 'buildingDamage',
          index,
          entityId: (damage.target as Record<string, unknown> | undefined)?.id ?? null,
          status: 'unverified',
          reason: 'identical-damage-row-without-outcome-id-may-represent-multiple-hits',
        });
      }
      seenBuildingDamageRows.add(signature);
      const target = damage.target && typeof damage.target === 'object'
        ? damage.target as Record<string, unknown>
        : {};
      checkIdentity(target, 'buildingDamage.target', index, ['id', 'type'], event.turn);
      const source = damage.source && typeof damage.source === 'object'
        ? damage.source as Record<string, unknown>
        : null;
      if (!source && damage.sourceUnknown !== true) {
        attributionIssues.push({
          turn: event.turn,
          eventId: event.id,
          entityId: target.id ?? null,
          status: 'mismatch',
          reason: 'building-damage-source-omitted-without-unknown-marker',
        });
      } else if (!source) {
        attributionIssues.push({
          turn: event.turn,
          eventId: event.id,
          entityId: target.id ?? null,
          status: 'unverified',
          reason: 'building-damage-source-explicitly-unknown',
        });
      } else {
        checkIdentity(source, 'buildingDamage.source', index, ['id', 'type'], event.turn);
        if (damage.sourceUnknown === true) {
          attributionIssues.push({
            turn: event.turn,
            eventId: event.id,
            entityId: source.id ?? null,
            status: 'mismatch',
            reason: 'building-source-present-but-marked-unknown',
          });
        }
        if (isNonEmptyString(source.id)) {
          sourceReferences.push({ event, collection: 'buildingDamage.source', entityId: source.id });
        }
      }
    });
    checkRows('buildingExits', ['id', 'type']);
    const transactions = Array.isArray(payload.resourceTransactions)
      ? payload.resourceTransactions as Array<Record<string, unknown>> : [];
    transactions.forEach((transaction, index) => {
      for (const field of ['id', 'resource', 'source'] as const) {
        if (!isNonEmptyString(transaction[field])) {
          identityIssues.push({
            turn: event.turn,
            eventId: event.id,
            collection: 'resourceTransactions',
            index,
            transactionId: transaction.id ?? null,
            field,
            reason: 'missing-or-blank',
          });
        }
      }
      if (isNonEmptyString(transaction.resource) &&
        !['IRON', 'WOOD', 'CRYSTALS'].includes(transaction.resource)) {
        identityIssues.push({
          turn: event.turn,
          eventId: event.id,
          collection: 'resourceTransactions',
          index,
          transactionId: transaction.id ?? null,
          field: 'resource',
          reason: 'invalid-resource',
        });
      }
      if (isNonEmptyString(transaction.source) && !knownResourceSources.has(transaction.source)) {
        attributionIssues.push({
          turn: event.turn,
          eventId: event.id,
          transactionId: transaction.id ?? null,
          status: 'unverified',
          reason: 'unsupported-resource-source-label',
          source: transaction.source,
        });
      }
      if (typeof transaction.amount !== 'number' || !Number.isFinite(transaction.amount)) {
        identityIssues.push({
          turn: event.turn,
          eventId: event.id,
          collection: 'resourceTransactions',
          index,
          transactionId: transaction.id ?? null,
          field: 'amount',
          reason: 'not-finite-number',
        });
      }
      if (transaction.entityKind !== null && transaction.entityKind !== undefined &&
        !isNonEmptyString(transaction.entityId)) {
        referenceIssues.push({
          turn: event.turn,
          eventId: event.id,
          collection: 'resourceTransactions',
          transactionId: transaction.id ?? null,
          entityId: transaction.entityId ?? null,
          status: 'mismatch',
          reason: 'entity-kind-without-entity-id',
        });
      }
      if (transaction.source === 'UNCLASSIFIED_SOURCE' || transaction.source === 'UNCLASSIFIED_SINK') {
        attributionIssues.push({
          turn: event.turn,
          eventId: event.id,
          transactionId: transaction.id ?? null,
          status: 'unverified',
          reason: 'resource-source-unclassified',
        });
      }
    });
    const action = payload.action && typeof payload.action === 'object'
      ? payload.action as Record<string, unknown>
      : null;
    if (action) {
      for (const field of ['actionId', 'actionKind'] as const) {
        if (!isNonEmptyString(action[field])) {
          identityIssues.push({
            turn: event.turn,
            eventId: event.id,
            collection: 'action',
            field,
            reason: 'missing-or-blank',
          });
        }
      }
      if (action.actor && typeof action.actor === 'object') {
        const actor = action.actor as Record<string, unknown>;
        checkIdentity(actor, 'action.actor', 0, ['id', 'type', 'faction'], event.turn);
        if (isNonEmptyString(actor.id)) {
          sourceReferences.push({ event, collection: 'action.actor', entityId: actor.id });
        }
      } else if (action.playerInitiated === true) {
        attributionIssues.push({
          turn: event.turn,
          eventId: event.id,
          status: 'unverified',
          reason: 'player-action-actor-unavailable',
        });
      }
    }
    for (const exit of exitRows) {
      if (exit.exitKind === 'death' && !exit.creditedSource &&
        ['combat', 'spell', 'unknown'].includes(String(exit.cause))) {
        attributionIssues.push({
          turn: event.turn,
          eventId: event.id,
          entityId: exit.id ?? null,
          status: 'unverified',
          reason: 'death-credit-source-unavailable',
        });
      }
    }
    for (const change of factionChangeRows) {
      if (change.cause === 'unknown' || !isNonEmptyString(change.actionId)) {
        attributionIssues.push({
          turn: event.turn,
          eventId: event.id,
          entityId: change.id ?? null,
          status: 'unverified',
          reason: 'faction-change-source-unavailable',
        });
      }
    }
  }
  const firstEntitySequence = new Map<string, number>();
  const firstRegistryTurn = new Map<string, number>();
  const recordEntityAt = (entityId: unknown, sequence: number) => {
    if (!isNonEmptyString(entityId)) return;
    const previous = firstEntitySequence.get(entityId);
    if (previous === undefined || sequence < previous) firstEntitySequence.set(entityId, sequence);
  };
  for (const identity of unitRegistry) {
    if (isNonEmptyString(identity.id)) {
      firstRegistryTurn.set(identity.id, Math.min(
        firstRegistryTurn.get(identity.id) ?? Number.POSITIVE_INFINITY,
        identity.firstObservedTurn,
      ));
    }
  }
  for (const boundary of uniqueRosterBoundaries) {
    for (const group of ['units', 'buildings'] as const) {
      const entries = boundary.state[group];
      if (Array.isArray(entries)) {
        for (const entry of entries as Array<Record<string, unknown>>) {
          recordEntityAt(entry.id, boundary.lastCommittedEventSequence);
        }
      }
    }
  }
  for (const event of sequencedEvents) {
    for (const field of ['damage', 'buildingDamage', 'exits', 'acquisitions', 'factionChanges', 'buildingExits'] as const) {
      const entries = event.payload[field];
      if (!Array.isArray(entries)) continue;
      for (const entry of entries as Array<Record<string, unknown>>) {
        recordEntityAt(entry.id, event.sequence);
        for (const side of ['source', 'target'] as const) {
          if (entry[side] && typeof entry[side] === 'object') {
            recordEntityAt((entry[side] as Record<string, unknown>).id, event.sequence);
          }
        }
      }
    }
  }
  const isKnownBeforeEvent = (
    entityId: string,
    event: typeof currentSchemaEvents[number],
  ): boolean =>
    (firstEntitySequence.get(entityId) ?? Number.POSITIVE_INFINITY) < event.sequence ||
    (firstRegistryTurn.get(entityId) ?? Number.POSITIVE_INFINITY) < event.turn;
  const duplicateLifecycleIssues = (['exits', 'buildingExits', 'acquisitions'] as const)
    .flatMap((collection) => {
      const occurrences = new Map<string, Array<{ turn: number; eventId: string; sequence: number }>>();
      for (const event of sequencedEvents) {
        const rows = Array.isArray(event.payload[collection])
          ? event.payload[collection] as Array<Record<string, unknown>>
          : [];
        for (const row of rows) {
          if (!isNonEmptyString(row.id)) continue;
          const events = occurrences.get(row.id) ?? [];
          if (!events.some((occurrence) => occurrence.sequence === event.sequence)) {
            events.push({ turn: event.turn, eventId: event.id, sequence: event.sequence });
          }
          occurrences.set(row.id, events);
        }
      }
      return [...occurrences.entries()]
        .filter(([, events]) => events.length > 1)
        .map(([entityId, events]) => ({
          entityId,
          collection,
          events,
          turn: events[events.length - 1].turn,
          eventId: events[events.length - 1].eventId,
          status: 'mismatch',
          reason: collection === 'acquisitions'
            ? 'entity-acquired-more-than-once-across-events'
            : 'entity-exited-more-than-once-across-events',
        }));
    });
  for (const reference of sourceReferences) {
    if (isKnownBeforeEvent(reference.entityId, reference.event)) continue;
    referenceIssues.push({
      turn: reference.event.turn,
      eventId: reference.event.id,
      collection: reference.collection,
      entityId: reference.entityId,
      status: 'unverified',
      reason: 'source-not-observed-before-event-in-registry-boundaries-or-lifecycle',
    });
    attributionIssues.push({
      turn: reference.event.turn,
      eventId: reference.event.id,
      entityId: reference.entityId,
      status: 'unverified',
      reason: 'source-reference-not-observed-before-event',
    });
  }
  const duplicateEventIds = duplicateValues(sequencedEvents
    .map((event) => event.id)
    .filter(isNonEmptyString));
  const duplicateCommitIds = duplicateValues(sequencedEvents
    .map((event) => event.commitId)
    .filter(isNonEmptyString));
  const duplicateEventSequences = duplicateValues(sequencedEvents
    .map((event) => String(event.sequence)));
  const duplicateResourceTransactionIds = duplicateValues(ledgerSummary.resourceLedger.transactions
    .map((transaction) => transaction.id)
    .filter(isNonEmptyString));
  const duplicateActionIds = [...actionsById.entries()]
    .filter(([, count]) => count > 1)
    .map(([id]) => id);
  const duplicateIdentifiers = {
    eventIds: duplicateEventIds,
    commitIds: duplicateCommitIds,
    sequences: duplicateEventSequences,
    actionIds: duplicateActionIds,
    resourceTransactionIds: duplicateResourceTransactionIds,
  };
  const strictIdentityDefects = identityIssues.filter((issue) =>
    currentSchemaSegments.some((segment) => segment.turn === issue.turn),
  );
  const missingTargetReferences = currentSchemaEvents.flatMap((event) => {
    const referencedEntities = [
      ...(Array.isArray(event.payload.damage) ? (event.payload.damage as Array<Record<string, unknown>>)
        .map((damage) => ({ collection: 'damage.target', target: damage.target })) : []),
      ...(Array.isArray(event.payload.buildingDamage) ? (event.payload.buildingDamage as Array<Record<string, unknown>>)
        .map((damage) => ({ collection: 'buildingDamage.target', target: damage.target })) : []),
    ];
    return referencedEntities.flatMap(({ collection, target: rawTarget }) => {
      const target = rawTarget && typeof rawTarget === 'object'
        ? rawTarget as Record<string, unknown> : {};
      if (!isNonEmptyString(target.id) || isKnownBeforeEvent(target.id, event)) return [];
      const appearsInSameEventLifecycle = (['exits', 'acquisitions', 'factionChanges', 'buildingExits'] as const)
        .some((field) => Array.isArray(event.payload[field]) &&
          (event.payload[field] as Array<Record<string, unknown>>)
            .some((entry) => entry.id === target.id));
      const observedBefore = [...uniqueRosterBoundaries].reverse().find((boundary) =>
        boundary.lastCommittedEventSequence < event.sequence,
      );
      const observedAfter = uniqueRosterBoundaries.find((boundary) =>
        boundary.lastCommittedEventSequence >= event.sequence,
      );
      const hasAuthoritativeBracketingBoundaries = !!observedBefore && !!observedAfter &&
        [observedBefore, observedAfter].every((boundary) =>
          boundary.segmentSchemaVersion >= GAMEPLAY_TRACE_SCHEMA_VERSION &&
          boundary.segmentCoverage.player === 'complete' &&
          boundary.segmentCoverage.enemy === 'complete' &&
          boundary.segmentCoverage.transition === 'complete',
        );
      const appearsInObservedAfterBoundary = !!observedAfter &&
        ['units', 'buildings'].some((group) => {
          const entries = observedAfter.state[group];
          return Array.isArray(entries) &&
            (entries as Array<Record<string, unknown>>).some((entry) => entry.id === target.id);
        });
      return [{
        turn: event.turn,
        eventId: event.id,
        collection,
        entityId: target.id,
        status: hasAuthoritativeBracketingBoundaries &&
          !appearsInSameEventLifecycle &&
          !appearsInObservedAfterBoundary ? 'mismatch' : 'unverified',
        reason: appearsInSameEventLifecycle
          ? 'target-has-lifecycle-record-in-same-event'
          : appearsInObservedAfterBoundary
            ? 'target-present-in-observed-after-boundary'
            : hasAuthoritativeBracketingBoundaries
          ? 'target-absent-from-complete-bracketing-boundaries-and-lifecycle'
          : 'target-not-observed-in-available-registry-or-boundaries',
      }];
    });
  });
  referenceIssues.push(...missingTargetReferences);
  const coverageByTurn = coverageIntervals.map((interval) => ({
    turn: interval.turn,
    status: interval.player === 'complete' && interval.enemy === 'complete' && interval.transition === 'complete'
      ? 'matched'
      : 'partial',
    phases: {
      player: interval.player,
      enemy: interval.enemy,
      transition: interval.transition,
    },
    reasons: interval.reasons,
  }));
  const coverageStatus = segments.length === 0
    ? 'unavailable'
    : incompleteCoverageTurns.length > 0 || currentSchemaSegments.length !== segments.length ||
      meta.gameplayCapped || meta.capped || !completeCoverageObserved
      ? 'partial'
      : 'matched';
  const requiredEventFamilyStatus = segments.length === 0 ? 'unavailable' : 'unverified';
  const statusOf = (args: {
    mismatches?: boolean;
    partial?: boolean;
    unavailable?: boolean;
    unverified?: boolean;
  }): 'matched' | 'mismatch' | 'partial' | 'unavailable' | 'unverified' => {
    if (args.mismatches) return 'mismatch';
    if (args.unavailable) return 'unavailable';
    if (args.partial) return 'partial';
    if (args.unverified) return 'unverified';
    return 'matched';
  };
  const coverageDimensionStatus = statusOf({
    unavailable: coverageStatus === 'unavailable',
    partial: coverageStatus === 'partial',
    unverified: requiredEventFamilyStatus === 'unverified',
  });
  const versionObservations = segments.flatMap((segment) => segment.events.length > 0
    ? segment.events.map((event) => ({
      turn: segment.turn,
      sequence: event.sequence,
      gameVersion: event.gameVersion || segment.gameVersion,
    }))
    : [{ turn: segment.turn, sequence: -1, gameVersion: segment.gameVersion }])
    .filter((entry) => isNonEmptyString(entry.gameVersion))
    .sort((a, b) => a.turn - b.turn || a.sequence - b.sequence);
  const observedGameVersions = [...new Set(versionObservations.map((entry) => entry.gameVersion))];
  const versionChanges = versionObservations.flatMap((entry, index) => {
    const previous = versionObservations[index - 1];
    return previous && previous.gameVersion !== entry.gameVersion
      ? [{ from: previous.gameVersion, to: entry.gameVersion, turn: entry.turn, sequence: entry.sequence }]
      : [];
  });
  const recordingSegmentsByTurn = [...segments].sort((a, b) => a.turn - b.turn);
  const recordingToggleTransitions = recordingSegmentsByTurn.flatMap((segment, index) => {
    const previous = recordingSegmentsByTurn[index - 1];
    return previous && previous.coverage.enabled !== segment.coverage.enabled
      ? [{
        fromTurn: previous.turn,
        toTurn: segment.turn,
        fromEnabled: previous.coverage.enabled,
        toEnabled: segment.coverage.enabled,
      }]
      : [];
  });
  const continuityIssues = {
    checkpoint: checkpointMatched ? 'matched' : checkpoint?.verified ? 'mismatch' : 'unverified',
    recordingToggles: [
      ...recordingToggleTransitions,
      ...currentSchemaSegments.flatMap((segment) =>
        segment.events.length > 0 && !segment.coverage.enabled
          ? [{ turn: segment.turn, reason: 'events-present-while-recording-disabled' }]
          : [],
      ),
    ],
    disabledOrCappedSegments: segments.filter((segment) =>
      !segment.coverage.enabled || Object.values(segment.coverage).some((value) => value === 'capped'),
    ).map((segment) => ({ turn: segment.turn, coverage: segment.coverage })),
    gameVersions: observedGameVersions,
    versionChanges,
    versionHistoryStatus: observedGameVersions.length > 0 ? 'observed' : 'unavailable',
    rewinds: rewindHistory,
  };
  const aggregationMetrics = {
    unitsRecruited: {
      status: statusOf({
        unavailable: ledgerSummary.recruitmentLedger.reconciliation.status === 'baseline-or-checkpoint-unavailable',
        mismatches: ledgerSummary.recruitmentLedger.reconciliation.status === 'discrepancy',
      }),
      comparison: ledgerSummary.recruitmentLedger.reconciliation,
      semantics: 'Paid recruitment acquisitions match gameStats.unitsRecruited.',
    },
    unitsKilled: {
      status: 'unverified',
      semantics: 'Legacy unitsKilled uses path-specific credit and removal rules that do not match canonical credited deaths in every case.',
      observedDelta: ledgerSummary.legacyGameStats.boundaryDelta?.unitsKilled ?? null,
      canonicalCreditedDeaths: ledgerSummary.perTurn.reduce((sum, turn) => sum + turn.creditedPlayerKills, 0),
    },
    unitsLost: {
      status: 'unverified',
      semantics: 'Legacy unitsLost includes path-specific environmental removals and does not consistently match canonical exits.',
      observedDelta: ledgerSummary.legacyGameStats.boundaryDelta?.unitsLost ?? null,
      canonicalPlayerLosses: ledgerSummary.perTurn.reduce((sum, turn) => sum + turn.playerUnitLosses, 0),
    },
    damageDealt: {
      status: 'unverified',
      semantics: 'Legacy damage counters do not uniformly use actual clamped HP loss and can include shields or overkill.',
      observedDelta: ledgerSummary.legacyGameStats.boundaryDelta?.damageDealt ?? null,
      canonicalActualHpLoss: ledgerSummary.perTurn.reduce((sum, turn) => sum + turn.playerDamageDealt, 0),
    },
    damageReceived: {
      status: 'unverified',
      semantics: 'Legacy damage counters do not uniformly use actual clamped HP loss and can include shields or overkill.',
      observedDelta: ledgerSummary.legacyGameStats.boundaryDelta?.damageReceived ?? null,
      canonicalActualHpLoss: ledgerSummary.perTurn.reduce((sum, turn) => sum + turn.playerDamageReceived, 0),
    },
  };
  const applicableAggregationStatus = statusOf({
    mismatches: Object.values(aggregationMetrics).some((metric) => metric.status === 'mismatch') ||
      ledgerSummary.recruitmentLedger.reconciliation.status === 'discrepancy',
    unavailable: Object.values(aggregationMetrics).every((metric) => metric.status === 'unavailable'),
    partial: Object.values(aggregationMetrics).some((metric) => metric.status === 'partial') ||
      (Object.values(aggregationMetrics).some((metric) => metric.status === 'matched') &&
        Object.values(aggregationMetrics).some((metric) => metric.status === 'unverified')),
    unverified: Object.values(aggregationMetrics).some((metric) => metric.status === 'unverified'),
  });
  const dimensionResults = {
    coverage: {
      status: coverageDimensionStatus,
      campaign: {
        status: coverageDimensionStatus,
        phaseIntervalsStatus: coverageStatus,
        completeTurns: completeCoverageTurns,
        incompleteTurns: incompleteCoverageTurns,
        oldSchemaTurns: segments.filter((segment) => segment.schemaVersion < GAMEPLAY_TRACE_SCHEMA_VERSION)
          .map((segment) => ({ turn: segment.turn, schemaVersion: segment.schemaVersion })),
      },
      segments: segments.map((segment) => ({
        turn: segment.turn,
        status: segment.schemaVersion >= GAMEPLAY_TRACE_SCHEMA_VERSION &&
          segment.coverage.enabled &&
          segment.coverage.player === 'complete' && segment.coverage.enemy === 'complete' &&
          segment.coverage.transition === 'complete' &&
          !Object.values(segment.coverage).some((value) => value === 'capped')
          ? 'matched' : 'partial',
        schemaVersion: segment.schemaVersion,
        observedEventKinds: [...new Set(segment.events.map((event) => event.kind))],
        requiredEventFamilies: {
          status: segment.schemaVersion >= GAMEPLAY_TRACE_SCHEMA_VERSION &&
            segment.coverage.enabled &&
            segment.coverage.player === 'complete' && segment.coverage.enemy === 'complete' &&
            segment.coverage.transition === 'complete' ? 'unverified' : 'partial',
          phaseCaptureStatus: segment.schemaVersion >= GAMEPLAY_TRACE_SCHEMA_VERSION &&
            segment.coverage.enabled &&
            segment.coverage.player === 'complete' && segment.coverage.enemy === 'complete' &&
            segment.coverage.transition === 'complete' ? 'matched' : 'partial',
          observed: [...new Set(segment.events.map((event) => event.kind))],
          applicability: 'A complete phase captures all commits. A family absent from an event-free interval is not independently known to have been applicable.',
        },
        coverage: segment.coverage,
      })),
      turns: coverageByTurn,
      requiredEventFamilies: {
        status: requiredEventFamilyStatus,
        possibleEventKinds: ['GAMEPLAY_LEDGER', 'STATE_PATCH', 'COMMITTED_EVENTS'],
        applicability: 'The trace does not encode a per-turn expected-family manifest. Phase completeness is evidence that all commits were recorded, but family absence alone cannot prove a missed event.',
      },
    },
    identity: {
      status: statusOf({
        mismatches: strictIdentityDefects.length > 0 ||
          duplicateEventIds.length > 0 || duplicateCommitIds.length > 0 ||
          duplicateEventSequences.length > 0 ||
          duplicateResourceTransactionIds.length > 0 ||
          duplicateActionIds.length > 0 ||
          duplicateOutcomeIssues.some((issue) => issue.status === 'mismatch') ||
          referenceIssues.some((issue) => issue.status === 'mismatch'),
        unavailable: segments.length === 0,
        partial: currentSchemaSegments.length > 0 && currentSchemaSegments.length !== segments.length,
        unverified: referenceIssues.some((issue) => issue.status === 'unverified') ||
          duplicateOutcomeIssues.some((issue) => issue.status === 'unverified') ||
          currentSchemaSegments.length === 0,
      }),
      campaign: { defects: strictIdentityDefects, references: referenceIssues },
      segments: currentSchemaSegments.map((segment) => ({
        turn: segment.turn,
        status: strictIdentityDefects.some((issue) => issue.turn === segment.turn) ? 'mismatch' : 'matched',
        defects: strictIdentityDefects.filter((issue) => issue.turn === segment.turn),
      })),
      turns: [...new Set(currentSchemaEvents.map((event) => event.turn))].map((turn) => ({
        turn,
        status: strictIdentityDefects.some((issue) => issue.turn === turn) ? 'mismatch' : 'matched',
        defects: strictIdentityDefects.filter((issue) => issue.turn === turn),
      })),
      duplicateIdentifiers,
      duplicateOutcomes: duplicateOutcomeIssues,
    },
    lifecycle: {
      status: statusOf({
        mismatches: rosterComparisons.some((comparison) => comparison.status === 'discrepancy') ||
          unresolvedNewDeaths.length > 0 ||
          duplicateLifecycleIssues.length > 0 ||
          exits.some((exit) => exit.exitKind !== 'death' && exit.exitKind !== 'despawn' &&
            exit.exitKind !== 'replacement' && exit.exitKind !== 'unknown-exit'),
        unavailable: rosterComparisons.length === 0,
        partial: rosterComparisons.some((comparison) => comparison.status !== 'matched') ||
          currentSchemaSegments.length !== segments.length,
        unverified: missingHistoricalIdentities.length > 0 ||
          exits.some((exit) => exit.exitKind === 'unknown-exit'),
      }),
      campaign: {
        comparisons: rosterComparisons,
        unresolvedDeaths: unresolvedNewDeaths,
        duplicateLifecycleRecords: duplicateLifecycleIssues,
        historicalMissingIdentityCount: missingHistoricalIdentities.length,
      },
      segments: segments.map((segment) => ({
        turn: segment.turn,
        status: rosterComparisons.some((comparison) =>
          comparison.status === 'discrepancy' &&
          [comparison.from, comparison.to].some((boundary) =>
            boundary && typeof boundary === 'object' && 'turn' in boundary &&
            (boundary as { turn: number }).turn === segment.turn,
          ),
        ) ? 'mismatch' : (() => {
          const related = rosterComparisons.filter((comparison) =>
            [comparison.from, comparison.to].some((boundary) =>
              boundary && typeof boundary === 'object' && 'turn' in boundary &&
              (boundary as { turn: number }).turn === segment.turn,
            ),
          );
          return related.length > 0 && related.every((comparison) => comparison.status === 'matched')
            ? 'matched'
            : related.length > 0 ? 'partial'
              : segment.schemaVersion >= GAMEPLAY_TRACE_SCHEMA_VERSION ? 'unverified' : 'unavailable';
        })(),
      })),
      turns: rosterComparisons.map((comparison) => ({
        turn: (comparison.to as { turn?: number } | undefined)?.turn ?? null,
        status: comparison.status === 'discrepancy' ? 'mismatch'
          : comparison.status === 'matched' ? 'matched' : 'partial',
        discrepancies: comparison.discrepancies,
      })),
    },
    reconciliation: {
      status: statusOf({
        mismatches: boundaryResourceResiduals.some((residual) => residual.status === 'discrepancy') ||
          ledgerSummary.resourceLedger.commitDiscrepancies.length > 0 ||
          ledgerBalanceMismatch,
        unavailable: boundaryResourceResiduals.length === 0,
        partial: boundaryResourceResiduals.some((residual) => residual.status === 'unavailable'),
      }),
      campaign: {
        boundaryResiduals: boundaryResourceResiduals,
        transactionCommitDiscrepancies: ledgerSummary.resourceLedger.commitDiscrepancies,
        ledgerBalances: ledgerSummary.resourceLedger.reconciliation,
      },
      segments: segments.map((segment) => ({
        turn: segment.turn,
        status: boundaryResourceResiduals.some((residual) =>
          (residual.fromTurn === segment.turn || residual.toTurn === segment.turn) &&
          residual.status === 'discrepancy',
        ) ? 'mismatch' : boundaryResourceResiduals.some((residual) =>
          residual.fromTurn === segment.turn || residual.toTurn === segment.turn,
        ) ? boundaryResourceResiduals.some((residual) =>
          (residual.fromTurn === segment.turn || residual.toTurn === segment.turn) &&
          residual.status === 'unavailable',
        ) ? 'unavailable' : 'matched' : 'unavailable',
        checks: boundaryResourceResiduals.filter((residual) =>
          residual.fromTurn === segment.turn || residual.toTurn === segment.turn,
        ),
      })),
      turns: [...new Set(boundaryResourceResiduals.map((residual) => residual.toTurn))].map((turn) => ({
        turn,
        checks: boundaryResourceResiduals.filter((residual) => residual.toTurn === turn),
        status: boundaryResourceResiduals.some((residual) =>
          residual.toTurn === turn && residual.status === 'discrepancy',
        ) ? 'mismatch' : boundaryResourceResiduals.some((residual) =>
          residual.toTurn === turn && residual.status === 'unavailable',
        ) ? 'unavailable' : 'matched',
      })),
    },
    attribution: {
      status: statusOf({
        mismatches: attributionIssues.some((issue) => issue.status === 'mismatch'),
        unavailable: currentSchemaEvents.length === 0,
        partial: currentSchemaSegments.length !== segments.length,
        unverified: attributionIssues.some((issue) => issue.status === 'unverified'),
      }),
      campaign: {
        issues: attributionIssues,
        unknownSourceCount: attributionIssues.filter((issue) => issue.status === 'unverified').length,
      },
      segments: segments.map((segment) => ({
        turn: segment.turn,
        status: attributionIssues.some((issue) => issue.turn === segment.turn && issue.status === 'mismatch')
          ? 'mismatch'
          : attributionIssues.some((issue) => issue.turn === segment.turn && issue.status === 'unverified')
            ? 'unverified' : segment.schemaVersion >= GAMEPLAY_TRACE_SCHEMA_VERSION ? 'matched' : 'unavailable',
        issues: attributionIssues.filter((issue) => issue.turn === segment.turn),
      })),
      turns: [...new Set(attributionIssues.map((issue) => issue.turn))].map((turn) => ({
        turn,
        status: attributionIssues.some((issue) => issue.turn === turn && issue.status === 'mismatch')
          ? 'mismatch' : 'unverified',
        issues: attributionIssues.filter((issue) => issue.turn === turn),
      })),
    },
    aggregation: {
      status: applicableAggregationStatus,
      campaign: aggregationMetrics,
      nonComparableLegacyMetrics: Object.keys(aggregationMetrics)
        .filter((metric) => metric !== 'unitsRecruited')
        .map((metric) => ({ metric, status: 'unverified' })),
      segments: ledgerSummary.perTurn.map((turn) => ({
        turn: turn.turn,
        status: 'unverified',
        metrics: {
          attacks: turn.playerInitiatedAttackCount,
          spells: turn.playerSpellCastCount,
          creditedKills: turn.creditedPlayerKills,
          playerLosses: turn.playerUnitLosses,
        },
        reason: 'No authoritative per-turn gameStats snapshot delta is available for this segment.',
      })),
      turns: ledgerSummary.perTurn.map((turn) => ({
        turn: turn.turn,
        status: 'unverified',
        canonical: turn,
      })),
    },
    continuity: {
      status: statusOf({
        mismatches: checkpoint?.verified === true && !checkpointMatched,
        unavailable: segments.length === 0,
        partial: coverageStatus === 'partial' || continuityIssues.disabledOrCappedSegments.length > 0,
        unverified: !checkpointMatched || continuityIssues.recordingToggles.length > 0,
      }),
      campaign: {
        checkpointMatched,
        checkpointVerified: checkpoint?.verified ?? false,
        saveLoadBoundaryCount: uniqueRosterBoundaries.filter((boundary) =>
          boundary.snapshotRole === 'checkpoint' || boundary.checkpointKind === 'SAVE',
        ).length,
        ...continuityIssues,
      },
      segments: segments.map((segment) => ({
        turn: segment.turn,
        status: continuityIssues.disabledOrCappedSegments.some((entry) => entry.turn === segment.turn)
          ? 'partial' : 'matched',
        gameVersion: segment.gameVersion,
        runId: segment.runId,
        checkpointBoundaryCount: segment.boundaries.filter((boundary) =>
          boundary.snapshotRole === 'checkpoint' || boundary.checkpointKind === 'SAVE',
        ).length,
      })),
      turns: coverageByTurn.map((entry) => ({
        turn: entry.turn,
        status: entry.status,
        reasons: entry.reasons,
      })),
    },
  };
  const dimensionStatuses = Object.values(dimensionResults).map((dimension) => dimension.status);
  const hasDimensionMismatch = dimensionStatuses.includes('mismatch');
  const overallStatus = dimensionStatuses.includes('mismatch')
    ? 'mismatch'
    : dimensionStatuses.includes('partial')
        ? 'partial'
        : dimensionStatuses.includes('unavailable')
          ? 'unavailable'
          : dimensionStatuses.includes('unverified')
            ? 'unverified'
            : 'matched';

  return {
    schemaVersion: 2,
    status: hasHardDiscrepancy || hasDimensionMismatch
      ? 'discrepancy'
      : overallStatus === 'matched' ? 'matched' : 'partial-or-unavailable',
    overallStatus,
    dimensions: dimensionResults,
    coverage: {
      completeTurns: completeCoverageTurns,
      incompleteTurns: incompleteCoverageTurns,
      terminalTurn: terminalBoundary?.turn ?? (checkpoint?.runCompleted ? checkpoint.turn : null),
      terminalOutcome: terminalBoundary?.runOutcome ?? checkpoint?.runOutcome ?? null,
      checkpointVerified: checkpoint?.verified ?? false,
      checkpointMatched,
      recordingTruncated: meta.gameplayCapped || incompleteCoverageTurns.some((entry) =>
        entry.player === 'capped' || entry.enemy === 'capped' || entry.transition === 'capped',
      ),
      oldGameplaySchemaSegments: segments.filter((segment) => segment.schemaVersion < GAMEPLAY_TRACE_SCHEMA_VERSION)
        .map((segment) => ({ turn: segment.turn, schemaVersion: segment.schemaVersion })),
      historicalGameplayUnavailable,
      historicalGameplayCoverageStatus: historicalGameplayUnavailable ? 'partial-or-unavailable' : 'complete',
      rewinds: rewindHistory,
      streamCaps: { aiRowsCapped: meta.capped, gameplayEventsCapped: meta.gameplayCapped, gameplayCapBytes: meta.gameplayCapBytes },
      exportMode: mode,
      gameplayCompleteAcrossAllModes: true,
      aiRowsFilteredByMode: mode === 'flaggedOnly',
    },
    roster: {
      status: rosterComparisons.length === 0
        ? 'unavailable-no-adjacent-roster-boundaries'
        : rosterComparisons.every((comparison) => comparison.status === 'matched')
          ? 'matched'
          : rosterComparisons.some((comparison) => comparison.status === 'discrepancy')
            ? 'discrepancy'
            : 'partial',
      comparisons: rosterComparisons,
      terminalRosterCount: terminalBoundary?.state.units
        ? (terminalBoundary.state.units as unknown[]).length
        : null,
      terminalRoster: terminalBoundary?.state.units
        ? (terminalBoundary.state.units as Array<Record<string, unknown>>).map((unit) => ({
          id: unit.id ?? null,
          type: unit.type ?? null,
          faction: unit.faction ?? null,
        }))
        : null,
      activeRosterIdentityGaps,
      deathCountsAreNotUsedForConservation: true,
    },
    lifecycleIdentity: {
      newFormatDeathCount: newFormatDeaths.length,
      unresolvedNewDeaths: unresolvedNewDeaths.map((exit) => ({
        id: exit.id ?? null,
        typeKnown: typeof exit.type === 'string' && exit.type.length > 0,
        factionKnown: typeof exit.faction === 'string' && exit.faction.length > 0,
      })),
      historicalMissingIdentityCount: missingHistoricalIdentities.length,
      historicalMissingIdentityStatus: 'unknown-not-backfilled',
    },
    actions: {
      committedAttackCount: actionRows.filter((action) => String(action.actionKind ?? '').startsWith('ATTACK_')).length,
      committedSpellCount: actionRows.filter((action) => action.actionKind === 'CAST_SPELL').length,
      actionCount: actionRows.length,
      duplicateActionIds: [...actionsById.entries()].filter(([, count]) => count > 1).map(([id]) => id),
      playbackEventsCounted: false,
    },
    damage: {
      actualHpLoss: knownDamageRows.reduce((sum, damage) => sum + (damage.hpLost as number), 0),
      actualHpLossRows: knownDamageRows.length,
      unknownHpLossRows: unknownDamageRows.length,
      netBoundaryHpComparison: 'not-computed-healing-or-max-hp-changes-may-intervene',
    },
    deaths: {
      classifiedDeathCount: deaths.length,
      creditedDeathCount: deaths.filter((exit) => exit.credited === true).length,
      classifiedExitCount: exits.filter((exit) =>
        ['death', 'despawn', 'replacement'].includes(String(exit.exitKind)),
      ).length,
      unclassifiedExitCount: exits.filter((exit) =>
        !['death', 'despawn', 'replacement'].includes(String(exit.exitKind)),
      ).length,
      exitsByCause: Object.fromEntries([...new Set(exits.map((exit) => String(exit.cause ?? 'unknown')))]
        .map((cause) => [cause, exits.filter((exit) => String(exit.cause ?? 'unknown') === cause).length])),
    },
    resources: {
      reconciliation: ledgerSummary.resourceLedger.reconciliation,
      commitDiscrepancies: ledgerSummary.resourceLedger.commitDiscrepancies,
      boundaryResiduals: boundaryResourceResiduals,
      independentlyVerifiableUpkeepTransactions: ledgerSummary.resourceLedger.transactions
        .filter((transaction) => transaction.source === 'BUILDING_UPKEEP' || transaction.source === 'UNIT_UPKEEP' || transaction.source === 'SPECIALIST_UPKEEP'),
    },
    recruitment: {
      paidRecruitmentCount: paidRecruitments.length,
      actualCostTotal: recruitmentCosts,
      acquisitionCountsByKind: acquisitionKinds,
      legacyStatReconciliation: ledgerSummary.recruitmentLedger.reconciliation,
    },
    legacyCounters: {
      canonicalPerTurn: ledgerSummary.perTurn.map((turn) => ({
        turn: turn.turn,
        attacks: turn.playerInitiatedAttackCount,
        spells: turn.playerSpellCastCount,
        actualPlayerDamageDealt: turn.playerDamageDealt,
        actualPlayerDamageReceived: turn.playerDamageReceived,
        creditedPlayerKills: turn.creditedPlayerKills,
        playerLosses: turn.playerUnitLosses,
      })),
      gameStatsEventAndBoundaryDeltas: ledgerSummary.legacyGameStats,
      equalityRequired: false,
      aiSummaryKillLossEqualityRequired: false,
    },
    exportSizeBytes: 0,
    partialExport: {
      mode,
      aiRowsFiltered: mode === 'flaggedOnly',
      gameplayLedgerRetained: true,
    },
    recordingStorage: {
      gameplayEventCount: meta.gameplayEventCount,
      gameplayEventBytes: meta.gameplayEventByteEstimate,
      gameplaySegmentAndBoundaryBytes: Math.max(0, meta.gameplayByteEstimate - meta.gameplayEventByteEstimate),
      gameplayCapBytes: meta.gameplayCapBytes,
      averageEventBytes: meta.gameplayEventCount > 0
        ? meta.gameplayEventByteEstimate / meta.gameplayEventCount
        : null,
      runtimeOverheadMeasured: false,
    },
  };
}

function foldUnits(chunks: readonly AiTraceChunk[]): FoldedUnitRow[] {
  const byIndex = new Map<number, FoldedUnitRow>();
  for (const chunk of chunks) {
    for (const row of chunk.units) {
      const previous = byIndex.get(row[0]);
      if (!previous) {
        byIndex.set(row[0], [...row] as FoldedUnitRow);
        continue;
      }
      const merged = [...previous] as FoldedUnitRow;
      if (!merged[2] && row[2]) merged[2] = row[2];
      if (merged[3] < 0 && row[3] >= 0) merged[3] = row[3];
      if (merged[4] === null && row[4] !== null) merged[4] = row[4];
      if (merged[5] < 0 && row[5] >= 0) merged[5] = row[5];
      if (merged[6] < 0 && row[6] >= 0) merged[6] = row[6];
      if (merged[7] < 0 && row[7] >= 0) {
        merged[7] = row[7];
        merged[8] = row[8];
      } else if (merged[7] >= 0 && !merged[8] && row[8]) {
        merged[8] = row[8];
      }
      merged[9] = Math.max(merged[9], row[9]);
      byIndex.set(row[0], merged);
    }
  }
  return [...byIndex.values()].sort((a, b) => a[0] - b[0]);
}

function foldUnitRegistry(
  chunks: readonly AiTraceChunk[],
  segments: Awaited<ReturnType<typeof readRun>>['gameplaySegments'],
): AiTraceUnitIdentity[] {
  const byId = new Map<string, AiTraceUnitIdentity>();
  for (const chunk of chunks) {
    const identities = new Map(
      (chunk.unitRegistry ?? []).map((identity) => [identity.id, identity]),
    );
    for (const identity of chunk.unitRegistry ?? []) {
      const previous = byId.get(identity.id);
      if (!previous) {
        byId.set(identity.id, {
          ...identity,
          spawnPosition: identity.spawnPosition ? [...identity.spawnPosition] : null,
        });
        continue;
      }
      byId.set(identity.id, {
        ...previous,
        type: previous.type ?? identity.type,
        faction: previous.faction ?? identity.faction,
        spawnTurn: previous.spawnTurn ?? identity.spawnTurn,
        spawnBuildingId: previous.spawnBuildingId ?? identity.spawnBuildingId,
        spawnBuildingKnown: previous.spawnBuildingKnown || identity.spawnBuildingKnown,
        spawnPosition: previous.spawnPosition ?? (identity.spawnPosition ? [...identity.spawnPosition] : null),
        exitTurn: previous.exitTurn ?? identity.exitTurn,
        exitCause: previous.exitCause ?? identity.exitCause,
        exitKind: previous.exitKind ?? identity.exitKind,
        exitType: previous.exitType ?? identity.exitType,
        exitFaction: previous.exitFaction ?? identity.exitFaction,
        maxLevel: Math.max(previous.maxLevel, identity.maxLevel),
      });
    }
    for (const row of chunk.units) {
      if (identities.has(row[1])) continue;
      const legacy: AiTraceUnitIdentity = {
        uIdx: row[0],
        id: row[1],
        type: row[2] || null,
        faction: null,
        firstObservedTurn: row[3],
        spawnTurn: null,
        spawnBuildingId: null,
        spawnBuildingKnown: false,
        spawnPosition: null,
        exitTurn: row[7] >= 0 ? row[7] : null,
        exitCause: row[8] || null,
        exitKind: row[7] >= 0 ? (row[8] === 'DESPAWN' ? 'despawn' : 'death') : null,
        exitType: null,
        exitFaction: null,
        maxLevel: row[9],
      };
      const previous = byId.get(legacy.id);
      if (!previous) {
        byId.set(legacy.id, legacy);
      } else {
        byId.set(legacy.id, {
          ...previous,
          type: previous.type ?? legacy.type,
          exitTurn: previous.exitTurn ?? legacy.exitTurn,
          exitCause: previous.exitCause ?? legacy.exitCause,
          exitKind: previous.exitKind ?? legacy.exitKind,
          exitType: previous.exitType ?? legacy.exitType,
          exitFaction: previous.exitFaction ?? legacy.exitFaction,
          maxLevel: Math.max(previous.maxLevel, legacy.maxLevel),
        });
      }
    }
  }
  let nextObservedIndex = Math.max(-1, ...[...byId.values()].map((identity) => identity.uIdx)) + 1;
  for (const segment of segments) {
    for (const boundary of segment.boundaries) {
      const observedUnits = boundary.state.units;
      if (!Array.isArray(observedUnits)) continue;
      for (const observed of observedUnits as Array<Record<string, unknown>>) {
        if (typeof observed.id !== 'string') continue;
        const previous = byId.get(observed.id);
        const faction = observed.faction === 'PLAYER' || observed.faction === 'ENEMY'
          ? observed.faction
          : null;
        const type = typeof observed.type === 'string' ? observed.type : null;
        if (!previous) {
          byId.set(observed.id, {
            uIdx: nextObservedIndex++,
            id: observed.id,
            type,
            faction,
            firstObservedTurn: boundary.turn,
            spawnTurn: null,
            spawnBuildingId: null,
            spawnBuildingKnown: false,
            spawnPosition: null,
            exitTurn: null,
            exitCause: null,
            exitKind: null,
            exitType: null,
            exitFaction: null,
            maxLevel: typeof observed.level === 'number' ? observed.level : 0,
          });
          continue;
        }
        byId.set(observed.id, {
          ...previous,
          type: previous.type ?? type,
          faction: previous.faction ?? faction,
          firstObservedTurn: Math.min(previous.firstObservedTurn, boundary.turn),
          maxLevel: Math.max(previous.maxLevel, typeof observed.level === 'number' ? observed.level : 0),
        });
      }
    }
  }
  return [...byId.values()].sort((a, b) => a.uIdx - b.uIdx);
}

function foldBuildings(chunks: readonly AiTraceChunk[]): Array<[number, string, string]> {
  const byIndex = new Map<number, [number, string, string]>();
  for (const chunk of chunks) {
    for (const row of chunk.buildings) {
      byIndex.set(row[0], [...row] as [number, string, string]);
    }
  }
  return [...byIndex.values()].sort((a, b) => a[0] - b[0]);
}

function buildSummaries(chunks: readonly AiTraceChunk[]): SummaryRow[] {
  return [...chunks]
    .sort((a, b) => a.turn - b.turn)
    .map((chunk) => [
      chunk.summary.t,
      chunk.summary.eu,
      chunk.summary.pu,
      chunk.summary.pHp,
      chunk.summary.pAtk,
      chunk.summary.pB,
      chunk.summary.eHp,
      chunk.summary.eAtk,
      chunk.summary.eB,
      chunk.summary.em,
      chunk.summary.lf,
      [...chunk.summary.front] as [number, number],
      chunk.summary.sp,
      chunk.summary.budget ? JSON.parse(JSON.stringify(chunk.summary.budget)) as SummaryRow[13] : null,
      { ...chunk.summary.acts },
      { ...chunk.summary.stops },
      chunk.summary.blocked,
      chunk.summary.static,
      chunk.summary.slot2,
      chunk.summary.kills,
      chunk.summary.losses,
      [...chunk.summary.lockouts],
      chunk.summary.threats.map((entry) => ({ ...entry, p: [entry.p[0], entry.p[1]] as [number, number] })),
    ]);
}

function buildUnitDefs(units: readonly FoldedUnitRow[]) {
  const seenTypes = new Set<string>();
  for (const row of units) {
    if (row[2]) seenTypes.add(row[2]);
  }
  return [...seenTypes]
    .sort()
    .map((type) => {
      const def = UNIT_DEFINITIONS[type as keyof typeof UNIT_DEFINITIONS];
      if (!def) return null;
      return {
        type,
        maxHp: def.maxHp,
        attack: def.attack,
        defense: def.defense,
        moveRange: def.moveRange,
        attackRange: def.attackRange,
        movementActions: def.movementActions,
        tags: [...def.tags],
      };
    })
    .filter((definition): definition is NonNullable<typeof definition> => definition !== null);
}

function deriveFlagNames(rows: readonly AiRow[], summaries: readonly SummaryRow[]): string[][] {
  const flagsPerRow = rows.map(() => new Set<string>());
  const rowsByUnit = new Map<number, Array<{ index: number; row: AiRow }>>();
  const rowsByTurnAndUnit = new Map<string, number[]>();
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const unitRows = rowsByUnit.get(row[2]) ?? [];
    unitRows.push({ index, row });
    rowsByUnit.set(row[2], unitRows);
    const key = `${row[0]}:${row[2]}`;
    const turnUnitRows = rowsByTurnAndUnit.get(key) ?? [];
    turnUnitRows.push(index);
    rowsByTurnAndUnit.set(key, turnUnitRows);
  }

  const summaryByTurn = new Map(summaries.map((summary) => [summary[0], summary]));

  rows.forEach((row, index) => {
    const flags = flagsPerRow[index];
    const actionName = ACTION_TABLE[row[3]];
    const isMovementAction = MOVEMENT_ACTIONS.has(actionName) || row[18] >= 0;
    const targetDistance = row[14] >= 0 && row[15] >= 0 ? edgeCircleDistance(row[7], row[8], row[14], row[15]) : -1;

    if (isMovementAction && row[17] === 0) flags.add('BLOCKED_MOVE');
    if (row[18] === getStopCode('NO_PATH')) flags.add('NO_PATH');
    if (row[18] === getStopCode('BLOCKED_UNIT') && row[19] > 0) flags.add('CONGESTED');
    if (row[17] === 0 && row[6].includes(EXPLODE_INDEX) && row[3] !== EXPLODE_INDEX) flags.add('EXPLODE_AVAILABLE_UNUSED');
    if ((row[23] & SLID_MASK) !== 0) flags.add('SLID');
    if (straightLineHasBridgeOpportunity(row) && (row[23] & BRIDGE_USED_MASK) === 0 && row[20].includes('B') === false && row[12] !== 0) flags.add('BRIDGE_AVAILABLE_UNUSED');
    if (row[17] > 0 && targetDistance > 0 && row[19] > 1.5 * targetDistance) flags.add('TERRAIN_DETOUR');
    if (typeof row[4] === 'number' && typeof row[5] === 'number' && row[4] - row[5] < CLOSE_CALL_DELTA) flags.add('CLOSE_CALL');
    if (row[25] === 0 && row[6].length >= 4) flags.add('DOMINATED_BY_BASE');
    if (row[24][6] === 1 && row[17] === 0 && row[21] === 0 && row[24][2] >= 0 && row[24][2] <= 4) flags.add('IDLE_ON_OWN_BUILDING');
    if (row[24][7] >= 0 && row[24][7] <= AI_TRACE.THREAT_RADIUS && !DEFENSIVE_ACTIONS.has(actionName)) flags.add('THREAT_IGNORED');
    if ((row[23] & DIED_MASK) !== 0 && row[21] < row[22]) flags.add('SUICIDE_ATTACK');

    const turnSummary = summaryByTurn.get(row[0]);
    const turnUnitKey = `${row[0]}:${row[2]}`;
    const turnUnitRows = rowsByTurnAndUnit.get(turnUnitKey) ?? [];
    if (turnSummary && turnUnitRows.length === 1 && row[1] === 1 && (row[23] & DIED_MASK) === 0) {
      flags.add('SLOT2_UNUSED');
    }
  });

  for (const unitRows of rowsByUnit.values()) {
    unitRows.sort((a, b) => a.row[0] - b.row[0] || a.row[1] - b.row[1]);
    const byTurnStart = new Map<number, { index: number; row: AiRow }>();
    for (const entry of unitRows) {
      if (entry.row[1] === 1 && !byTurnStart.has(entry.row[0])) {
        byTurnStart.set(entry.row[0], entry);
      }
    }
    const starts = [...byTurnStart.values()].sort((a, b) => a.row[0] - b.row[0]);
    for (let i = AI_TRACE.STUCK_TURNS - 1; i < starts.length; i += 1) {
      const window = starts.slice(i - AI_TRACE.STUCK_TURNS + 1, i + 1);
      const positionsMatch = window.every((entry) => entry.row[7] === window[0].row[7] && entry.row[8] === window[0].row[8]);
      const consecutive = window.every((entry, offset) => entry.row[0] === window[0].row[0] + offset);
      if (positionsMatch && consecutive) {
        flagsPerRow[window[window.length - 1].index].add('STUCK');
      }
    }

    const visited = new Map<string, number>();
    for (const entry of starts) {
      const destinationKey = `${entry.row[9]},${entry.row[10]}`;
      const previousTurn = visited.get(destinationKey);
      if (previousTurn !== undefined && entry.row[0] - previousTurn <= AI_TRACE.OSCILLATION_WINDOW) {
        flagsPerRow[entry.index].add('OSCILLATION');
      }
      visited.set(destinationKey, entry.row[0]);
    }
  }

  return flagsPerRow.map((flagSet) => [...flagSet].sort());
}

function buildLegend(modeColumns: readonly string[]) {
  return {
    columns: [...modeColumns],
    actions: [...ACTION_TABLE],
    stopReasons: [...STOP_TABLE],
    outcomeBits: [...OUTCOME_BITS],
    terrainCodes: [
      'P plains',
      'F forest',
      'M mountain',
      'C canyon',
      'W water',
      'E empty',
      'B bridge-crossed tile',
      'suffix f frozen, b burning, c corrupted',
    ],
    ctxFields: [
      'zone',
      'rowsToLavaFront',
      'distNearestPlayerUnit',
      'distNearestPlayerBuilding',
      'alliesWithinAllyRadius',
      'standingBuildingIndex',
      'standingBuildingFaction',
      'distNearestThreatenedOwnBuilding',
    ],
    flags: [
      { name: 'BLOCKED_MOVE', definition: 'Movement action that produced zero tiles.' },
      { name: 'NO_PATH', definition: 'Movement stopped because no path or fallback move existed.' },
      { name: 'CONGESTED', definition: 'Movement stopped on a blocked path tile after a path was found.' },
      { name: 'EXPLODE_AVAILABLE_UNUSED', definition: 'A zero-move row where EXPLODE was a scored candidate but was not chosen.' },
      { name: 'SLID', definition: 'Outcome bits show frozen-slide displacement occurred.' },
      { name: 'BRIDGE_AVAILABLE_UNUSED', definition: 'Best-effort straight-line bridge opportunity without a BRIDGE_USED outcome bit.' },
      { name: 'TERRAIN_DETOUR', definition: 'Recorded path length is more than 1.5x the edge-circle distance to target.' },
      { name: 'CLOSE_CALL', definition: 'Winner score beat the runner-up by less than AI_TRACE.CLOSE_CALL_DELTA.' },
      { name: 'DOMINATED_BY_BASE', definition: 'Winner was dominated by BASE while at least three other positive-score candidates existed.' },
      { name: 'IDLE_ON_OWN_BUILDING', definition: 'Unit stayed idle on an enemy-owned building while a player threat was nearby.' },
      { name: 'THREAT_IGNORED', definition: 'Threatened own building was nearby and the action was not a defensive response.' },
      { name: 'STUCK', definition: 'Same start tile repeated for AI_TRACE.STUCK_TURNS consecutive turns.' },
      { name: 'OSCILLATION', definition: 'Destination position repeats within AI_TRACE.OSCILLATION_WINDOW turns for the same unit index.' },
      { name: 'BAD_TARGET', definition: 'Reserved best-effort flag for riskier-than-available target choices when enough data exists.' },
      { name: 'SUICIDE_ATTACK', definition: 'Unit died while dealing less damage than it received.' },
      { name: 'SLOT2_UNUSED', definition: 'Unit only recorded a first-slot action on that turn.' },
    ],
    terms: [...TERM_TABLE],
  };
}

function buildModeColumns(mode: TraceExportMode): string[] {
  const base = mode === 'noTerms'
    ? AI_ROW_COLUMNS.filter((column) => !TERM_COLUMNS.has(column))
    : AI_ROW_COLUMNS;
  return [...base, FLAG_COLUMN];
}

function buildGameVersionHistory(
  chunks: readonly AiTraceChunk[],
  segments: Awaited<ReturnType<typeof readRun>>['gameplaySegments'],
): Array<{ gameVersion: string; firstTurn: number; lastTurn: number }> {
  const observations = [
    ...chunks.map((chunk) => ({
      turn: chunk.turn,
      sequence: -1,
      gameVersion: chunk.gameVersion,
    })),
    ...segments.flatMap((segment) => segment.events.length > 0
      ? segment.events.map((event) => ({
        turn: segment.turn,
        sequence: event.sequence,
        gameVersion: event.gameVersion || segment.gameVersion,
      }))
      : [{
        turn: segment.turn,
        sequence: -1,
        gameVersion: segment.gameVersion,
      }]),
  ].filter((entry): entry is { turn: number; sequence: number; gameVersion: string } =>
    typeof entry.gameVersion === 'string' && entry.gameVersion.length > 0,
  ).sort((a, b) => a.turn - b.turn || a.sequence - b.sequence);
  const history: Array<{ gameVersion: string; firstTurn: number; lastTurn: number }> = [];
  for (const entry of observations) {
    const last = history[history.length - 1];
    if (last?.gameVersion === entry.gameVersion) {
      last.lastTurn = Math.max(last.lastTurn, entry.turn);
    } else {
      history.push({
        gameVersion: entry.gameVersion,
        firstTurn: entry.turn,
        lastTurn: entry.turn,
      });
    }
  }
  return history;
}

export async function buildTraceExport(slotId: string, mode: TraceExportMode): Promise<{ blob: Blob; filename: string } | null> {
  const { meta, chunks, gameplaySegments } = await readRun(slotId);
  if (!meta || (chunks.length === 0 && gameplaySegments.length === 0)) return null;

  const rows = chunks.flatMap((chunk) => chunk.rows);
  const units = foldUnits(chunks);
  const unitRegistry = foldUnitRegistry(chunks, gameplaySegments);
  const buildings = foldBuildings(chunks);
  const summaries = buildSummaries(chunks);
  const actionStats = computeActionStats(rows);
  const unitDefs = meta.legacyExportSnapshot?.unitDefs ?? buildUnitDefs(units);
  const derivedFlagNames = deriveFlagNames(rows, summaries);
  let flatRowIndex = 0;
  const fullRows = chunks.flatMap((chunk) => chunk.rows.map((row, index) => {
    const derived = derivedFlagNames[flatRowIndex++];
    const preserved = chunk.rowFlagNames?.[index];
    return cloneRowWithFlags(row, preserved ? [...preserved] : derived);
  }));
  const flaggedRows = fullRows.filter((row) => {
    const flagNames = row[row.length - 1] as string[];
    return flagNames.length > 0;
  });
  const modeColumns = buildModeColumns(mode);
  const outputRows = (mode === 'flaggedOnly' ? flaggedRows : fullRows).map((row) =>
    mode === 'noTerms' ? stripTermColumns(row) : row,
  );
  const slotMeta = await getSlotMeta(slotId);
  const checkpoint = await getSlotCheckpoint(slotId);
  const gameVersionHistory = buildGameVersionHistory(chunks, gameplaySegments);
  const recordingGameVersion = typeof meta.recordingGameVersion === 'string' && meta.recordingGameVersion.length > 0
    ? meta.recordingGameVersion
    : gameVersionHistory[0]?.gameVersion
      ?? (meta.gameVersion || null);
  const recordingGameVersionStatus = meta.recordingGameVersion || gameVersionHistory.length > 0
    ? 'recorded'
    : meta.gameVersion ? 'legacy-metadata-only' : 'unavailable';
  const safeSlotName = sanitizeSlotName(slotMeta?.name ?? meta.slotName ?? 'save');
  const timestamp = formatTimestamp(new Date());
  const lastTurn = meta.lastTurn >= 0
    ? meta.lastTurn
    : meta.lastGameplayTurn >= 0
      ? meta.lastGameplayTurn
      : chunks[chunks.length - 1]?.turn ?? 0;
  const firstGameplayTurn = meta.firstGameplayTurn >= 0 ? meta.firstGameplayTurn : meta.firstTurn;
  const lastGameplayTurn = meta.lastGameplayTurn >= 0 ? meta.lastGameplayTurn : meta.lastTurn;
  const coverageByTurn = new Map(gameplaySegments.map((segment) => [segment.turn, segment]));
  const coverageStartTurn = meta.firstTurn >= 0
    ? Math.min(meta.firstTurn, firstGameplayTurn)
    : firstGameplayTurn;
  const coverageEndTurn = Math.max(meta.lastTurn, lastGameplayTurn);
  const coverageIntervals = coverageStartTurn >= 0 && coverageEndTurn >= coverageStartTurn
    ? Array.from({ length: coverageEndTurn - coverageStartTurn + 1 }, (_, index) => {
      const turn = coverageStartTurn + index;
      const segment = coverageByTurn.get(turn);
      return segment ? {
        turn,
        gameVersion: segment.gameVersion,
        schemaVersion: segment.schemaVersion,
        ...segment.coverage,
      } : {
        turn,
        gameVersion: null,
        schemaVersion: null,
        enabled: null,
        player: getTraceStatus() === 'STOPPED_QUOTA' ? 'unavailable' : 'missing',
        enemy: getTraceStatus() === 'STOPPED_QUOTA' ? 'unavailable' : 'missing',
        transition: getTraceStatus() === 'STOPPED_QUOTA' ? 'unavailable' : 'missing',
        reasons: [getTraceStatus() === 'STOPPED_QUOTA'
          ? 'Gameplay telemetry could not be persisted because storage was unavailable.'
          : 'No gameplay segment was persisted for this turn.'],
      };
    })
    : [];
  const gameplayLedger = buildGameplayLedgerSummary(gameplaySegments, checkpoint);
  const gameplayValidation = buildGameplayValidation(
    gameplaySegments,
    coverageIntervals,
    gameplayLedger,
    checkpoint,
    mode,
    meta,
    unitRegistry,
  );
  const gameplayEvents = gameplaySegments
    .flatMap((segment) => segment.events.map((event) => ({
      ...event,
      gameVersion: event.gameVersion ?? segment.gameVersion,
      saveBoundaryStatus: !checkpoint?.verified || checkpoint.lastCommittedEventSequence === null
        ? 'unverified'
        : event.sequence <= checkpoint.lastCommittedEventSequence
          ? 'committed'
          : 'uncommitted',
    })))
    .sort((a, b) => a.sequence - b.sequence);

  const payload = {
    meta: {
      runId: meta.runId,
      game: recordingGameVersion,
      exportSchemaVersion: TRACE_EXPORT_SCHEMA_VERSION,
      recordingGameVersion,
      recordingGameVersionStatus,
      exportGameVersion: __APP_VERSION__,
      saveFormatVersion: slotMeta?.version ?? null,
      gameVersionHistory,
      gameVersionHistoryStatus: gameVersionHistory.length > 0 ? 'observed' : 'unavailable',
      schemaVersion: meta.schemaVersion,
      difficulty: meta.difficulty,
      turns: [meta.firstTurn, meta.lastTurn] as [number, number],
      aiSummaryTurns: [meta.firstTurn, meta.lastTurn] as [number, number],
      lastGameplayEventTurn: gameplaySegments.reduce((last, segment) =>
        segment.events.length > 0 ? Math.max(last, segment.turn) : last, -1),
      rows: rows.length,
      capped: meta.capped,
      mode,
      grid: { w: meta.gridWidth, h: meta.gridHeight },
      orientation: 'row 0 = north = enemy origin, higher y = south = player, lava advances toward lower y',
      distanceMetric: 'edge-circle, 8-directional, not Manhattan',
      gameplayRunId: meta.runId,
      gameplayTurns: [firstGameplayTurn, lastGameplayTurn] as [number, number],
      traceWriteStatus: getTraceStatus(),
      gameplayLastCommittedEventSequence: meta.gameplayLastEventSequence,
      gameplayMissingness: 'An absent segment or missing phase is uncovered, not an empty phase.',
      checkpoint: checkpoint ? { ...checkpoint } : {
        runId: null,
        checkpointId: null,
        turn: -1,
        phase: 'UNKNOWN',
        lastCommittedEventSequence: null,
        complete: false,
        terminalCause: null,
        includesPlayerPhase: false,
        pendingTransition: false,
        verified: false,
      },
      gameplayBytes: meta.gameplayByteEstimate,
      gameplayEventBytes: meta.gameplayEventByteEstimate,
      gameplayCapBytes: meta.gameplayCapBytes,
      gameplayCapped: meta.gameplayCapped,
      gameplayEventCount: meta.gameplayEventCount,
    },
    analysisGuide: ANALYSIS_GUIDE,
    legend: {
      ...buildLegend(modeColumns),
      ...(meta.legacyExportSnapshot?.legend ?? {}),
      columns: modeColumns,
      gameplay: {
        schemaVersion: GAMEPLAY_TRACE_SCHEMA_VERSION,
        phases: ['PLAYER', 'ENEMY', 'TRANSITION'],
        eventId: 'runId:turn:sequence. Sequence is monotonic within a run.',
        boundaryId: 'stateToken uniquely identifies a saved or recorded state boundary.',
        units: 'Positions are grid tiles, HP and resources use game-state units, turns are integer game turns.',
        missingValues: 'Null means unknown or unverified. Missing phase coverage is not equivalent to an empty phase.',
        coverage: 'Each segment reports enabled and per-phase coverage. Historic sections are missing when not observed.',
        storagePolicy: `Detailed gameplay events are capped at ${AI_TRACE.MAX_GAMEPLAY_EVENT_BYTES} bytes per run. Coverage markers and boundaries are retained when possible.`,
        statePatches: 'STATE_PATCH payloads are committed-state deltas, not animation replay events.',
        ledger: 'GAMEPLAY_LEDGER contains successful committed actions and committed-state damage/lifecycle deltas, independent from AI rows and animation playback.',
        legacyGameStats: 'The legacy counters are reported as observed deltas and boundary comparisons. They are path-specific and not a substitute for canonical events.',
        legacyGameStatsSemantics: {
          unitsKilledAndLost: 'Writers: combatSystem.ts, movementSystem.ts, graveZoneSystem.ts, infestedSystem.ts, spellSystem.ts, enemySystem.ts, tileStatusSystem.ts, corruptedQorkSystem.ts, buildingRemoval.ts, tunnelSystem.ts, lavaSystem.ts, and gameStore.ts. Increments are path-specific and faction-conditioned. Some combat, environmental, sacrifice, purge, and cleanup paths count while other exits or ownership changes do not.',
          damageDealtAndReceived: 'Writers: combatSystem.ts, enemySystem.ts, spellSystem.ts, tunnelSystem.ts, and gameStore.ts. Ordinary combat includes counters and building attacks. Secondary damage and environmental paths are not uniformly counted.',
          damageMeasurement: 'CombatResult-based increments use calculated hit damage, which can exceed remaining HP and can include damage later absorbed by Arcane Shield. Other direct increments vary by path.',
          behaviorChanged: false,
        },
      },
    },
    config: meta.legacyExportSnapshot?.config ?? {
      AI_SCORING: JSON.parse(JSON.stringify(AI_SCORING)),
      AI_RECRUITMENT: JSON.parse(JSON.stringify(AI_RECRUITMENT)),
      SPAWN_BUDGET: JSON.parse(JSON.stringify(SPAWN_BUDGET)),
      AI_TRACE: JSON.parse(JSON.stringify(AI_TRACE)),
    },
    unitDefs,
    units: {
      columns: [...UNIT_COLUMNS],
      rows: units.map((row) => [...row]),
    },
    unitRegistry: {
      columns: [
        'uIdx', 'id', 'type', 'faction', 'firstObservedTurn', 'spawnTurn', 'spawnBuildingId',
        'spawnBuildingKnown', 'spawnPosition', 'exitTurn', 'exitCause', 'exitKind', 'exitType', 'exitFaction', 'maxLevel',
      ],
      rows: unitRegistry.map((identity) => [
        identity.uIdx,
        identity.id,
        identity.type,
        identity.faction,
        identity.firstObservedTurn,
        identity.spawnTurn,
        identity.spawnBuildingId,
        identity.spawnBuildingKnown,
        identity.spawnPosition ? [...identity.spawnPosition] : null,
        identity.exitTurn,
        identity.exitCause,
        identity.exitKind,
        identity.exitType,
        identity.exitFaction,
        identity.maxLevel,
      ]),
    },
    gameplay: {
      schemaVersion: GAMEPLAY_TRACE_SCHEMA_VERSION,
      coverageIntervals,
      events: gameplayEvents,
      ledgerSummary: gameplayLedger,
      boundaries: gameplaySegments
        .flatMap((segment) => segment.boundaries.map((boundary) => ({
          ...boundary,
          recruitmentSnapshotStatus: boundary.state.recruitmentSnapshot
            && typeof boundary.state.recruitmentSnapshot === 'object'
            ? (boundary.state.recruitmentSnapshot as Record<string, unknown>).snapshotStatus ?? 'observed'
            : 'unavailable',
          recruitmentSnapshot: boundary.state.recruitmentSnapshot ?? null,
          runId: segment.runId,
          gameVersion: segment.gameVersion,
        })))
        .sort((a, b) => a.lastCommittedEventSequence - b.lastCommittedEventSequence),
    },
    validation: gameplayValidation,
    buildings: {
      columns: ['idx', 'id', 'type'],
      rows: buildings.map((row) => [...row]),
    },
    summaries: {
      columns: [...SUMMARY_COLUMNS],
      rows: summaries.map((row) => [...row]),
    },
    actionStats: {
      columns: [...ACTION_STATS_COLUMNS],
      rows: actionStats.map((row) => [...row]),
    },
    columns: modeColumns,
    rows: outputRows,
  };

  let serializedPayload = JSON.stringify(payload);
  for (let iteration = 0; iteration < 3; iteration += 1) {
    payload.validation.exportSizeBytes = new TextEncoder().encode(serializedPayload).byteLength;
    serializedPayload = JSON.stringify(payload);
  }
  return {
    blob: new Blob([serializedPayload], { type: 'application/json' }),
    filename: `volcanae-aitrace-${safeSlotName}-t${lastTurn}-${timestamp}${SAVE.TRACE_EXPORT_FILE_EXT}`,
  };
}
