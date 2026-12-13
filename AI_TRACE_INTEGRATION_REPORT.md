# Integration and analytical validation report

## Implementation

- `/home/runner/work/Volcanae/Volcanae/src/aiTraceExport.ts` adds machine-readable validation for checkpoint matching, phase coverage, roster conservation, unit identity, committed action counts, known HP loss, classified exits, resource residuals, recruitment and legacy counter comparisons.
- `/home/runner/work/Volcanae/Volcanae/src/aiTraceStore.ts` retains bounded rewind history with removed AI chunks, gameplay events and boundaries.
- `/home/runner/work/Volcanae/Volcanae/src/aiTrace.ts` defines the persisted rewind metadata.
- `/home/runner/work/Volcanae/Volcanae/src/__tests__/aiTraceExport.test.ts` exercises a deterministic two-turn export fixture with save/reload and terminal defeat.
- `/home/runner/work/Volcanae/Volcanae/src/__tests__/aiTrace.test.ts` checks that same-turn rewinds remain identifiable.
- `/home/runner/work/Volcanae/Volcanae/src/__tests__/fixtures/aiTraceIntegration.sample.json` contains a minimized projection of the fixture export.
- `/home/runner/work/Volcanae/Volcanae/CHANGELOG.md` and `/home/runner/work/Volcanae/Volcanae/package.json` record release `0.137.5`.

The export analysis guide is embedded in `analysisGuide` and documents definitions, example queries for legacy gaps, checkpoint and sampling limitations, and missing-data rules.

## Export schema compatibility

`meta.schemaVersion` continues to identify the AI trace schema. `meta.exportSchemaVersion` identifies export envelope version 3. The envelope distinguishes original recording version, export version, associated save format version and recorded game-version ranges. Missing version history is marked unavailable and is not reconstructed.

Legacy counter totals are `null` when no deltas were observed. When a subtotal exists, its coverage and campaign-total status are explicit. Historical gameplay is unavailable when coverage is absent or partial, and old AI rows, unit definitions, flags and summaries remain preserved without inferred lifecycle history.

Validation schema version 2 adds `overallStatus` and dimension results for coverage, identity, lifecycle, reconciliation, attribution, aggregation and continuity. Each dimension reports campaign-level findings with turn or segment details where evidence permits. `matched`, `mismatch`, `partial`, `unavailable` and `unverified` are distinct: a missing legacy observation is not a mismatch, and unknown source attribution is not proof of an incorrect total. The legacy `status` field remains for existing consumers, but it no longer reports success when a dimension has a mismatch or incomplete verification. Complete phase intervals remain separately marked even when the expected event-family manifest is unavailable, in which case overall validation is `unverified`.

Identity checks treat blank required fields in current-schema records as defects while leaving absent historical metadata unknown. A dangling target reference is a mismatch only when complete current-schema boundaries bracket the event and no lifecycle or registry record resolves it. Same-event lifecycle records and targets present in the following boundary remain unverified rather than being called dangling. Source identities missing from the observed registry are reported as unverified. Repeated event, commit, sequence, action or transaction identifiers are mismatches, and repeated acquisition or exit records for one entity across events are lifecycle mismatches. Multiple damage rows for one action remain allowed. Identical damage rows without stable outcome IDs are flagged as ambiguous, not assumed to be duplicate hits.

Resource validation compares actual signed transactions with observed stock changes and surfaces discrepancies from both roster-boundary intervals and ledger-baseline balances. It reports unresolved residuals and unclassified sources separately. Only paid recruitment is directly compared to the semantically equivalent `gameStats.unitsRecruited` counter; legacy kill, loss and damage counters are shown with canonical event totals but remain unverified where counting semantics differ. The aggregation dimension is partial when at least one metric is verified and others remain unverified, and unverified when none can be verified. Recording caps and disabled or legacy intervals reduce coverage confidence even if retained totals reconcile.

## Recording preference and end-game archive

New installations and settings records without a `recordAiTrace` preference enable recording. A boolean saved in the legacy `volcanae_dev_options` object is preserved as the user's preference. Older versions wrote the former default `false` into that field when any developer option was changed, so the legacy data cannot establish whether a saved `false` was an explicit opt-out. The migration policy consistently preserves every saved boolean, which can retain that former default as disabled.

The victory and defeat **Save Game Data** action waits for pending correlated saves, then strictly saves the final state with only an already verified matching trace checkpoint. Export does not append telemetry events or change recording coverage. The ZIP keeps the supported save JSON and, when enabled at export time and available, the existing combined trace/gameplay JSON. Telemetry is included only when its saved checkpoint ID, turn, phase, outcome and event sequence match the final save. Recording disabled at export time excludes telemetry from that archive without deleting it. If telemetry is missing or checkpoint alignment cannot be verified, the save is still exported alone with an explicit status.

## Fixture measurements

The deterministic fixture export is 109,231 bytes. Its nine persisted events use 5,138 bytes, while gameplay segment and boundary data use 14,847 bytes. That is about 571 serialized event bytes per commit under this fixture.

One local Vitest run measured about 15.5 ms for the fixture's nine trace writes using fake IndexedDB. This is a local write-path observation, not a device performance benchmark. Export metadata reports serialized storage overhead. Runtime overhead is not inferred by production exports. No threshold is imposed.

The fixture reconciles two complete turns, 12 adjacent-boundary resource checks, three deaths with known type and faction, one attack, one spell, 14 known HP loss, one paid recruit and the matching legacy recruitment delta. Its final roster includes three surviving units, including the observed spell source, and its final snapshot excludes the destroyed Barracks.

## Validation run

- `npm test -- --run src/__tests__/aiTraceExport.test.ts src/__tests__/legacyTraceCompatibility.test.ts src/__tests__/aiTrace.test.ts` passed, 80 tests across 3 files.
- `npm test -- --run` ran 1,953 tests across 176 files. 1,952 passed and one unrelated Khyron resonance animation test failed because it observed an extra overview close/open transition.
- `npm run lint` passed with 0 errors and 11 React hook warnings in unrelated UI components.
- `npm run build` passed. It runs `tsc -b` followed by the Vite production build. Vite reported the existing large-chunk warning and Browserslist reported stale `caniuse-lite` data.

`package.json` has no dedicated typecheck script. The build command is the available TypeScript check.

## Historical fixtures and remaining gaps

The regression suite reads the original schema-1 traces and version-29 saves from the repository's `Debug/` directory. It verifies the original versions, rows, summaries, unit metadata, missing-type counts, death counts and the provided trace-to-save identity counts. The fixture files remain unchanged.

The Campaign 83 summary count of 32 versus 33 in its save is retained as a sampling-boundary difference. The export does not reconcile the counts or infer a defect.

The tests load both saves through the supported import and migration path. Campaign 1 records a new committed event after load. Campaign 83 retains its terminal `GAME_OVER` phase and exports the observed terminal roster without creating a continuation. A legacy save without checkpoint identifiers is not reported as a matched checkpoint.

The integration fixture feeds deterministic committed ledger events through save, export and validation. Existing game-store tests exercise live recruitment, attack and spell instrumentation separately. The fixture is not a full campaign simulation, and it does not independently replay every combat or upkeep rule. The local timing observation has no recording-off runtime comparator. Legacy files without paired trace checkpoints retain unknown alignment and unavailable per-turn metrics.

## Live gameplay follow-up

`src/__tests__/aiTrace.test.ts` now runs one deterministic live scenario through production `useGameStore` actions and two `endPlayerTurn()` resolutions. It recruits a Spearman, commits a direct attack, casts multi-target Crystal Lightning, receives two Ember Demon kill rewards alongside the spell cost, processes enemy turns, flushes IndexedDB writes, exports the recorded trace, and rolls back through `loadIntoGame()`. The test checks the actual recruitment, damage source/target, spell action, gross crystal transactions, turn-boundary snapshots, and that discarded post-checkpoint events and AI rows do not remain after rollback. It then repeats the player actions and turns with recording disabled and compares each captured gameplay state plus the final seeded RNG state. Generated recruitment IDs are normalized only because they contain wall-clock and process-counter values.

The actual-gameplay export was generated and parsed by the integration test. In the measured run it contained 3 AI rows, 22 gameplay events and 10 boundaries. JSON-serialized AI rows were 307 bytes, gameplay events 20,156 bytes and boundaries 36,259 bytes. The combined trace export was 195,309 bytes. These are UTF-8 JSON payload measurements, not IndexedDB quota-accounting measurements or compressed ZIP sizes.

For a local runtime comparison, the same test measures only the paired recruit/attack/spell/two-turn action-and-snapshot sequence, excluding setup, save import/export and rollback. On Node v24.22.1, x86_64, Vitest 4.1.7 with fake IndexedDB, three runs measured recording-on at 62.1, 63.8 and 68.8 ms, and recording-off at 29.3, 32.5 and 29.1 ms. The medians were 63.8 and 29.3 ms respectively, an observed difference of 34.5 ms over this two-turn scenario. This is a small local test-harness observation, not a browser/device benchmark or an estimate for other campaigns.

Reproduce the live scenario and its data-quality assertions with:

```sh
npm test -- --run src/__tests__/aiTrace.test.ts -t "live multi-turn campaign"
```

In the follow-up run this focused test passed. The original Campaign 1 and Campaign 83 compatibility cases also passed, along with upkeep accounting, using:

```sh
npm test -- --run src/__tests__/legacyTraceCompatibility.test.ts src/__tests__/mageUpkeep.test.ts
```

This command passed 9 tests. The original files exercised are `/home/runner/work/Volcanae/Volcanae/Debug/volcanae-aitrace-Campaign 1-t175-20261211-2258.aitrace.json`, `/home/runner/work/Volcanae/Volcanae/Debug/Campaign 1.volcanae.json`, `/home/runner/work/Volcanae/Volcanae/Debug/volcanae-aitrace-Campaign 83-t34-20261208-1827.aitrace.json` and `/home/runner/work/Volcanae/Volcanae/Debug/Campaign 83.volcanae.json`. Campaign 1 retained its 10,270 AI rows across 175 turns, 581 registered units, 122 recorded deaths and turn-176 player save. Campaign 83 retained its 1,897 rows across 34 turns, 84 registered units, 4 recorded deaths and terminal turn-34 save. Its final AI summary reports 32 enemy units while its save contains 33; this remains a documented sampling difference, not a telemetry defect.

The existing end-game ZIP tests validate both victory and defeat filenames and archive entries, save-only behavior when recording is disabled or unavailable, checkpoint matching, and download failures. The live integration test separately generates the existing combined AI/gameplay trace export from real actions. The ZIP test still uses mocked save and trace providers rather than a terminal state generated by a live campaign, so the complete live-game-to-terminal-ZIP path is not yet demonstrated by one test.

### Remaining validation limits

- The paired simulation test exercises the supported coupled recording toggle only: AI and gameplay recording together enabled, then both disabled. The two mixed AI/gameplay recording combinations remain untested because the production controls intentionally couple them.
- RNG equality is checked at the end of the deterministic sequence, while authoritative game state is compared after each scripted action and turn. Per-action RNG snapshots, live game-version changes, every individual income source, specialist-modified capacity, conversion and all removal types are not covered by this one scenario; they remain covered only where existing targeted tests exercise them.
- Existing 175-turn and 8 MiB-cap tests in `src/__tests__/aiTrace.test.ts` use synthetic rows/events rather than 175 turns of the complete production simulation. This follow-up did not run a live campaign beyond 175 turns. The measured live sample is too small to justify changing either the 15,000-row AI cap or the 8 MiB gameplay-event cap.
- The live test generates and validates a gameplay-derived trace export, but does not commit a binary sample artifact. ZIP entry/checkpoint behavior is tested with mocked archive inputs as described above.
- Historical gameplay ledger events and exact save/trace checkpoint alignment are unavailable in the original fixtures. Their absence is a coverage limitation, not evidence that the historical outcomes were incorrect.

## Final follow-up validation

- `npm test -- --run src/__tests__/aiTrace.test.ts -t "live multi-turn campaign"` passed, 1 test.
- `npm test -- --run src/__tests__/legacyTraceCompatibility.test.ts src/__tests__/mageUpkeep.test.ts` passed, 9 tests.
- `npm test -- --run src/__tests__/endGameExport.test.ts src/__tests__/aiTraceExport.test.ts` passed, 31 tests.
- `npm test -- --run` ran 1,962 tests across 177 files: 1,961 passed and 1 failed. The failure is `src/__tests__/khyronResonanceAnimation.test.ts > keeps one overview open across lava advance and its queued resonance`, which observes an additional overview close/open transition. It is outside telemetry changes and also failed in the earlier full run.
- `npm run build` passed, including `tsc -b` and the production Vite build. Existing warnings reported the large minified chunk and stale Browserslist data.
- `npm run lint` passed with 0 errors and 11 React hook warnings in unrelated UI components.
- The secret scan found no secrets in the changed files.

CodeQL results are reported in the task closeout.
