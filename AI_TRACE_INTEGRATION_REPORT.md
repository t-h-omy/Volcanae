# Integration and analytical validation report

## Implementation

- `/home/runner/work/Volcanae/Volcanae/src/aiTraceExport.ts` adds machine-readable validation for checkpoint matching, phase coverage, roster conservation, unit identity, committed action counts, known HP loss, classified exits, resource residuals, recruitment and legacy counter comparisons.
- `/home/runner/work/Volcanae/Volcanae/src/aiTraceStore.ts` retains bounded rewind history with removed AI chunks, gameplay events and boundaries.
- `/home/runner/work/Volcanae/Volcanae/src/aiTrace.ts` defines the persisted rewind metadata.
- `/home/runner/work/Volcanae/Volcanae/src/__tests__/aiTraceExport.test.ts` exercises a deterministic two-turn export fixture with save/reload and terminal defeat.
- `/home/runner/work/Volcanae/Volcanae/src/__tests__/aiTrace.test.ts` checks that same-turn rewinds remain identifiable.
- `/home/runner/work/Volcanae/Volcanae/src/__tests__/fixtures/aiTraceIntegration.sample.json` contains a minimized projection of the fixture export.
- `/home/runner/work/Volcanae/Volcanae/CHANGELOG.md` and `/home/runner/work/Volcanae/Volcanae/package.json` record release `0.137.4`.

The export analysis guide is embedded in `analysisGuide` and documents definitions, example queries for legacy gaps, checkpoint and sampling limitations, and missing-data rules.

## Export schema compatibility

`meta.schemaVersion` continues to identify the AI trace schema. `meta.exportSchemaVersion` identifies export envelope version 2. The envelope distinguishes original recording version, export version, associated save format version and recorded game-version ranges. Missing version history is marked unavailable and is not reconstructed.

Legacy counter totals are `null` when no deltas were observed. When a subtotal exists, its coverage and campaign-total status are explicit. Historical gameplay is unavailable when coverage is absent or partial, and old AI rows, unit definitions, flags and summaries remain preserved without inferred lifecycle history.

## Fixture measurements

The deterministic fixture export is 89,679 bytes. Its nine persisted events use 4,909 bytes, while gameplay segment and boundary data use 14,256 bytes. That is about 545 serialized event bytes per commit under this fixture.

One local Vitest run measured about 15.5 ms for the fixture's nine trace writes using fake IndexedDB. This is a local write-path observation, not a device performance benchmark. Export metadata reports serialized storage overhead. Runtime overhead is not inferred by production exports. No threshold is imposed.

The fixture reconciles two complete turns, 12 adjacent-boundary resource checks, three deaths with known type and faction, one attack, one spell, 14 known HP loss, one paid recruit and the matching legacy recruitment delta. Its final roster includes two surviving units, and its final snapshot excludes the destroyed Barracks.

## Validation run

- `npm test -- --run src/__tests__/legacyTraceCompatibility.test.ts src/__tests__/aiTraceExport.test.ts src/__tests__/aiTrace.test.ts` passed, 76 tests across 3 files.
- `npm test -- --run` ran 1,949 tests across 176 files. 1,948 passed and one unrelated Khyron resonance animation test failed because it observed an extra overview close/open transition.
- `npm run lint` passed with 0 errors and 11 React hook warnings in unrelated UI components.
- `npm run build` passed. It runs `tsc -b` followed by the Vite production build. Vite reported the existing large-chunk warning and Browserslist reported stale `caniuse-lite` data.

`package.json` has no dedicated typecheck script. The build command is the available TypeScript check.

## Historical fixtures and remaining gaps

The regression suite reads the original schema-1 traces and version-29 saves from the repository's `Debug/` directory. It verifies the original versions, rows, summaries, unit metadata, missing-type counts, death counts and the provided trace-to-save identity counts. The fixture files remain unchanged.

The Campaign 83 summary count of 32 versus 33 in its save is retained as a sampling-boundary difference. The export does not reconcile the counts or infer a defect.

The tests load both saves through the supported import and migration path. Campaign 1 records a new committed event after load. Campaign 83 retains its terminal `GAME_OVER` phase and exports the observed terminal roster without creating a continuation. A legacy save without checkpoint identifiers is not reported as a matched checkpoint.

The integration fixture feeds deterministic committed ledger events through save, export and validation. Existing game-store tests exercise live recruitment, attack and spell instrumentation separately. The fixture is not a full campaign simulation, and it does not independently replay every combat or upkeep rule. The local timing observation has no recording-off runtime comparator. Legacy files without paired trace checkpoints retain unknown alignment and unavailable per-turn metrics.
