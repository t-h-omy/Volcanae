# config/

Game configuration for Volcanae (gameplay and presentation), split into domain modules.

## Modules

| File | Domain |
|---|---|
| `map.ts` | Map grid dimensions, lava advance interval, difficulty multipliers, and terrain generation parameters. |
| `tileStatus.ts` | Tile status whitelist per terrain type, burning-tile damage, corruption-suppressed tags, and terrain-tag tooltip definitions. |
| `economy.ts` | Resource production rates, building limits, market offer pool, population caps, and training penalties. |
| `progression.ts` | Unit XP reward values and level-up stat boosts. |
| `magic.ts` | Mage cast budget, rupture costs, and spell definitions. |
| `abilities.ts` | Balance-tunable constants for all tag/flag-based unit abilities, upgrade tradeoff tags, conditional active tags, and tag stat effects. The DESCRIPTION AUTHORING RULE for numeric text parameters lives here. |
| `units.ts` | Unit type interface, unit cost interface, and all unit definitions with parameters for localized catalog text. |
| `buildings.ts` | Building type interface, crystal building configs, and all building definitions with parameters for localized catalog text. |
| `tagInfo.ts` | Icons and numeric parameters for localized tooltip messages for each UnitTag. Kept separate from `abilities.ts` because it references `BUILDING_DEFINITIONS` at declaration time, which would create a cycle if merged. |
| `tech.ts` | Tech crystal income, research cost computation, and the full tech tree. |
| `specialists.ts` | Specialist definitions (single source of truth per specialist). |
| `enemyAi.ts` | Enemy spawn parameters, wave theme settings, AI action and recruitment scoring, and Sanctum Collapse configuration. |
| `save.ts` | Save slot caps, page size, storage keys, and export file extension. |
| `ui.ts` | HUD floater sizes, font sizes, popup timings, player changelog limits (CHANGELOG_UI). |
| `render.ts` | Tile sizes, breakpoints, render color palette, camera constants. |
| `animation.ts` | Animation timings, durations, keyframe constants. |
| `input.ts` | Touch and pointer interaction constants. |
| `hints.ts` | Hint IDs, hint texts, hint system constants. |
| `i18n.ts` | Supported locale metadata and localization thresholds. |
| `terrain.ts` | Terrain layer look per terrain and status, playfield border width (`BORDER_COLS`) and the Basalt Wall look, render quality, grid lines, lava preview heat, and dev tuning schema. |

## Rules

1. **Every gameplay tunable belongs in the module matching its domain.** Localized catalog messages receive numeric values through `textParams` backed by named config constants.
2. **Config modules may only import from `../src/types.ts` and from sibling `./` modules.** No other `src/` imports.
3. **Imports must be acyclic.** If a new export requires importing a module that already imports from your module, create a new module or restructure per the table above.
4. **`src/gameConfig.ts` is the compatibility barrel for gameplay modules only.** All existing consumers of the gameplay modules continue to import from it. The presentation and hint modules (`ui.ts`, `render.ts`, `animation.ts`, `input.ts`, `hints.ts`, `i18n.ts`, `terrain.ts`) are imported directly from `config/`.
