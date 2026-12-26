# Volcanae

A top down push forward strategy game built with React + TypeScript + Vite.

Grid orientation: see `src/GRID_ORIENTATION.md`.

## Languages

Available languages are English and German. Choose a language in Options; on first launch, the game automatically detects German browsers and uses English for other languages.

## Hint System

Volcanae includes a situational hint system for new players. Hints appear as a dismissable banner overlaying the resource bar on your first encounter with key game mechanics: economy basics, lava advance, combat rules, crystal chambers, summoned creature leashes, Khyron Resonance and Level Ups, Qork corruption, Infested spread, shared Mage portals, Ghoul Gravestones, and Stone Skin's movement lock. Each hint can be expanded to read a detailed explanation.

To toggle hints on or off, use the "Show hints" option in the New Campaign panel before starting a game, or in the in-game Options overlay (gear icon). The Options overlay also provides a "Reset hint counters" button so hints can reappear in new saves even after reaching the global show limit.

Display options let you reduce motion independently of your system setting and choose Off, Fine, or Bold grid lines. Reduce motion follows your system preference until you change it.

The main menu has a Changelog that lists player-facing changes grouped by day. A pulsing "!" on its button shows that there are entries you have not seen yet. The changelog text is English in every language.

The map uses animated procedural terrain for plains, canyons, water, lava, fog and tile statuses when WebGL2 is available. Choose High or Battery saver for animated terrain, or Basic for the original PNG terrain rendering. Devices without WebGL2 automatically use the PNG rendering.
The playfield is framed by an impassable Basalt Wall left and right, and the camera reaches its outer edge. Basic graphics uses the PNG wall.
Fog clouds retreat as tiles are revealed.
Lava advances as a flowing front, then engulfs buildings and units before they disappear beneath it.

Strongholds reveal more nearby tiles. Revealed ruins and empty forests or mountains can be selected for building guidance, and tapping outside the grid clears the current selection. **Next Unit** cycles actionable units independently of the selected unit and keeps its place across turns.

Tile statuses also tint forest, mountain, building and ruin sprites on affected tiles.

## Features

- ⚡ Vite for lightning-fast development
- ⚛️ React 19 with TypeScript
- 📱 PWA support (installable, offline capable)
- 🎨 Dark theme (black background, dark red accents)
- 📏 Fullscreen responsive design

## Game Data Recording and Export

Gameplay and AI telemetry recording is enabled by default. Use **Record Gameplay Data** in Options to control future recording. Turning recording off preserves data already collected. Developer Options retains the **AI Trace** submenu for trace statistics, export variants, and saved finished runs.

Victory and defeat screens provide one **Save Game Data** action. It downloads a ZIP containing the final save and, when recording is enabled and telemetry is available, the combined AI trace and gameplay telemetry export. If telemetry is unavailable or recording is off, the ZIP contains only the save.

## Mobile Map Controls

Touch map panning begins only after moving more than 10 CSS pixels from the initial touch position, at any zoom level. Smaller movements remain taps, while an established drag stays a drag until release even if your finger returns to its starting position. Pinch zoom, long-press deselection and swipe inertia are unchanged. The threshold is an initial tuning recommendation that still needs validation on a physical touch device.

## Mobile Construction

At widths up to 768 px, expanding **Construct Building** temporarily hides the selected-unit panel and **End Turn** while keeping the map visible. Tap the construction header again to restore the normal HUD. Changing units or tiles, losing construction eligibility, or opening a blocking hint or cave popup resets the menu.

Lists of one to three buildings use only their natural height. Longer lists show three full rows and half of the next row; swipe vertically within the list to see more while the header stays visible. Costs, resource warnings, locked-entry research navigation, and building confirmation are unchanged. Desktop and conversion menus retain their existing behavior.

## Getting Started

```bash
# Install dependencies
npm install

# Start development server
npm run dev

# Build for production
npm run build

# Preview production build
npm run preview

# Lint code
npm run lint
```

## PWA Configuration

The app is configured as a Progressive Web App with:
- Name: "Volcanae"
- Theme color: #1a0000 (dark red)
- Background color: #000000 (black)
- Service worker with generateSW strategy for offline support

The Android back gesture and browser Back close the visually topmost popup, panel, or menu page. Within a multi-page overlay, Back returns to the parent page before closing the overlay. Forced-choice overlays consume Back without action.

Visible enemy level-ups focus the camera and display a golden burst and level label before the next action.

## Scout Traps

Scouts granted **Set Trap** by the Trapsmith specialist may move and then place a trap in the same turn. Setting a trap spends their action and prevents further movement. Trap selection highlights legal placement tiles in gold, including the Scout's own tile when valid, instead of showing movement previews. Triggering enemies take damage immediately on arrival; surviving non-Alert ground units are stunned and the trap is consumed.

## Bridges

Bridgebuilders can build across a canyon tile from or to an existing bridge when its orientation matches the new span. Other adjacent bridges still block placement. Bridges remain neutral and cannot be captured by any faction, just like Markets.

A unit that has stood on a Market since the start of its turn can trade or restock its offers. Either action ends its turn. Crystal sell offers exchange 3 crystals for 10 wood or iron, or 5 crystals for 20 wood or iron.

## Tech Trees

The tech overlay has separate **Secular** and **Arcane** trees. **Conscription** roots the Secular tree; **Arcane Awakening** roots the Arcane tree and provides the Crystal Chamber, which can be built from the start. **Far Reach** unlocks Lumber Mill research, which gates Crossbowmen research without requiring a mill to be built. An active Lumber Mill can be built on a standard ruin and boosts nearby active Woodcutters. Forestry Steward expands its range without changing the bonus per mill. Crossbowmen remain recruitable through Archer Camps. The Arcane tree has four entry paths: **Crystal Mage**, **Necromancer**, and **Ember Cultist** each unlock their own Mage, Transpose, and Frostcraft; **Arcane Studies** opens research that improves every Mage, including **Concentration** and **Chamber Healing**. A Mage that takes no action for a turn stores one charge, which pays for an additional spell cast before its normal cast budget. Resonating Crystal Chambers heal nearby allied units. Arcane base research costs depend on depth below Arcane Awakening: 2 crystals at depth one, 4 at depth two, 7 at depth three, and 10 at depth four. Ember is added to these base costs.

Corrupted tiles suppress selected abilities of player units, while Crystalline tiles suppress enemy combat tags. Crystallize creates a permanent cross of Crystalline tiles on Plains, Forest and Mountain terrain. Tile statuses replace one another.

Puncture ignores defensive bonuses, but does not bypass a combat building's base defense or prevent its retaliation.

Passive defenders with defense can retaliate against adjacent attackers when normal retaliation rules allow it. Pierce can damage a hostile combat building behind its primary target, but cannot damage noncombat buildings or protected Sanctums.

The tree tabs and close button sit in a dock at the bottom of the screen.

## Magic System

Mages can be recruited from an active **Crystal Chamber** building after researching their path. The three Mage units share stats and recruitment limits, but each can cast only the spells of its path plus the common spells. Each Mage can cast one spell per turn (before or after moving, but not after attacking), and the **Archmage** specialist raises that per-turn budget to two casts. **Concentration** can add one stored charge to that budget, up to three casts in a turn.

Crystal Mages, Necromancers and Ember Cultists each cost 1 iron and 1 wood per turn in upkeep. Crystal Khyron has no upkeep.

**Arcane Studies** gives every Mage an **Arcane Shield** of 20 points. It absorbs damage before Stone Skin and HP, and regenerates 10 points at the start of your turn while any Crystal Chamber resonates. **Chamber Healing** restores nearby player units when a Crystal Chamber resonates. Heals never restore Arcane Shield, and lava, drowning and sacrifice still kill a shielded Mage. Amplification lets every Mage bind an own unit and cast spells from that unit's tile for the rest of the turn.

| Mage | Common spells | Path spells |
|------|---------------|-------------|
| Crystal Mage | Amplification, Transpose, Frostcraft, Rupture | Taunt, Stone Skin, Crystal Lightning, Crystal Cave, Crystallize, Portal, Crystal Tower |
| Necromancer | Amplification, Transpose, Frostcraft, Rupture | Raise Skeleton, Grave Mark, Death's Door, Embalm, Summon Ghoul, Grave Trap, Ember Rot, Grave Blessing |
| Ember Cultist | Amplification, Transpose, Frostcraft, Rupture | Brandmark Heal, Blood Frenzy, Emberbind, Corrupted Qork, Explode, Lava Mold, Blood Rush |

Spells are unlocked individually through the tech tree. The selected Mage's compact Spell Book lists only spells it owns and has unlocked, with descriptions and costs shown when opened. Scroll the list to see more spells. Available spells include:

| Spell | Effect |
|-------|--------|
| 🔄 Transpose | Swap two units of the same faction within range of the Mage. Swapped units cannot capture or trade until their next turn. |
| 📡 Amplification | Bind an own unit to relay the Mage's spell range |
| 🔥 Emberbind | Destroy a nearby Ember Nest, summoning a leashed Ember Demon |
| 🐗 Corrupted Qork | Summon a ready ranged, leashed creature on an empty corrupted tile; it loses HP off corruption and explodes on death |
| 🩸 Brandmark | Fully heal a friendly unit; the healed unit gains the BRANDMARKED tag, cannot be healed by Patch Up, and loses HP each turn, spawning a hostile Ember Demon on death. Enemy melee attackers stay in place when they kill a Brandmarked unit, leaving its tile available for the demon. |
| 💢 Blood Frenzy | Permanently halve an allied non-Mage unit's maximum HP and grant it permanent Berserk |
| 🫀 Blood Rush | Sacrifice an allied unit with unused actions to restore those actions to its allied neighbors, including newly recruited units. Recruits gain no other actions. Brandmarked units cannot be sacrificed. |
| 💀 Raise Skeleton | Animate a Gravestone as a Skeleton that acts at once and takes no counter-damage when attacking. |
| 🪦 Grave Mark | Mark enemies around a target tile to leave player Gravestones when they die on valid tiles |
| ⏳ Death's Door | Protect an own unit from lethal damage and grant 50% of its base ATK until the end of the next player turn, then it dies and leaves a Gravestone |
| ⚰️ Embalm | Turn an own unit on a player Gravestone into a permanent undead unit. It no longer needs population or can build, capture, heal or trade |
| 🧟 Summon Ghoul | Summon a Ghoul from an empty player Gravestone |
| 🍄 Ember Rot | Turn a player Gravestone into a rot source that damages Lava units in its area at the end of each enemy turn |
| 🕯️ Grave Blessing | Turn a player Gravestone into a blessing source that heals eligible own units in its area at the start of each player turn |
| 🦠 Lava Mold | Infect an enemy unit; Infested units take damage at faction-turn end and spread infection when they die |
| ❄️ Frostcraft | Freeze a Plains, Forest, Mountain or Water tile. Units that end movement on Frozen slide one more tile; sliding into water, a canyon or lava is fatal. Frozen Water carries your units, enemies cannot enter it, and the ice lasts until lava or another tile status replaces it. |
| 🔷 Crystallize | Create a permanent Crystalline tile and its four orthogonal neighbors on allowed terrain. Enemy units standing there lose their combat tags. |
| ☠️ Grave Trap | Turn a Gravestone into a trap, even under a unit. It stuns the next enemy to enter and nearby enemies in its area. An enemy already standing on it triggers it at the start of the enemy turn. It bursts and stuns every affected enemy at once. Alert units show their immunity. |
| 💥 Explode | Sacrifice a player unit to deal damage based on its current HP to each adjacent enemy. Units that leave a Gravestone on death still leave one. Brandmarked units cannot be sacrificed. |
| 💎 Crystal Tower | Sacrifice the Mage to erect a permanent Crystal Tower on its tile |
| 🌀 Portal | Create a permanent bidirectional portal pair on any two distinct empty tiles within Mage range; units of any faction can enter either endpoint |

Eligible units killed by Emberling explosions leave Gravestones on valid tiles. New Gravestones appear with a brief wisp and dust effect. Loaded Gravestones do not replay the effect. Enemies standing on player Gravestones lose DEF, and units raised from them rise from the ground.

Ember Rot and Grave Blessing cover their Gravestone and nearby tiles until the Gravestone is used up or destroyed. Summoned and Mech units cannot be healed by Grave Blessing. Where rot and blessing overlap, the most recently cast effect applies.
| 🎯 Taunt | Mark a friendly unit so hostile units must attack it whenever it is a legal target in range |
| 🪨 Stone Skin | Grant a friendly non-Mech unit a separate 50 HP pool that absorbs damage before normal HP and prevents voluntary movement while it remains |
| ⚡ Crystal Lightning | Fire a 20-power lightning volley from a Crystal Chamber; resonating Chambers chain the spell to nearby active Chambers |

Resonance is a spatial wave from a Crystal Chamber consumed by lava, or from a unit's death tile under The Martyr. It reaches player-owned Crystal Chambers and Crystal Caves over connected links of up to 3 tiles per hop, and each reached structure can relay the wave onward. Isolated structures stay dormant and keep their existing timer. A Crystal Cave can recruit a Crystal Drake only while that same Cave resonates. When a Drake dies before its linked Cave is lost, the Cave collapses into a ruin, including after combat, lava advance, or an Explode sacrifice. The wave's visual pulses follow the resolved links and hop order. The camera temporarily zooms out to show every column while following the wave, and lava advances do the same. Afterwards the camera zooms back to where it was before. Autocam holds each location until its visible results have played out. Player-started unit and building attacks do not move the camera.

The **Crystal Khyron** tech (child of Crystal Mage) unlocks a population-free Mech recruitable from a resonating Crystal Chamber for 5 iron and 3 Arcane Crystals, sharing the Chamber's recruitment limit with Mages. During active **Resonance**, its first eligible enemy kill, destroyed enemy building, or neutralized enemy Watchtower banks one persistent level, and each later Resonance can bank one more up to level 3. Capturing buildings does not count. Earned levels survive resonance expiration, later turns, and saves. One **Level Up** confirmation applies every banked level, the standard maximum-HP bonuses, a full HP restore, and the union of the defeated sources' transferable tags: Cleave, Pierce, Rage, Alert, Ironblood, Block, Puncture, Burn, Build & Capture, and Ranged. Inheriting Ranged also raises attack range to the defeated unit or building's range when higher. Khyrons never gain XP, cannot be healed or traded at a Market, and leave no Gravestone; their explicit Resonance self-heal remains available and triggers camera feedback when HP is restored. The unit panel shows remaining Resonance turns while active.

The **Summon Ghoul** tech unlocks a Ghoul spell after Raise Skeleton. A Ghoul has 30 base attack and can consume a Gravestone after moving. Each level adds one movement range, up to level 3. Active attack kills heal it for 50% of the defeated unit's remaining HP and leave a player Gravestone on a valid tile. Defensive counter-kills still heal it, but create a Gravestone only when the victim independently qualifies. It never gains XP.

The **Grave Mark** tech unlocks a spell after Raise Skeleton. It marks enemies in an area around a target tile. A marked enemy leaves a player Gravestone when it dies on a valid tile.

The **Lava Mold** tech unlocks a spell after Explode. Infested units take damage at the end of their faction's turn; when they die, nearby surviving units of either faction become Infested.

The **Crystal Lightning** tech is a child of Crystal Khyron. It unlocks the spell, which strikes every enemy unit within a player-owned Crystal Chamber's visibility radius. A resonating Chamber can chain to other active player Chambers, each of which fires its own volley.

A summoned Ember Demon or Corrupted Qork is **leashed** to its controller Mage. If the Mage moves more than `MAGE.EMBER_DEMON_LEASH_RANGE` tiles away (see `src/gameConfig.ts` for all balance numbers), the unit defects to the enemy at the end of the player turn. The UI traces the nearest valid leash route with a purple glow and switches to a red warning when no anchor is valid.

A Corrupted Qork follows the same leash and defection rules as an Ember Demon. It can move or attack on the turn it is summoned and gains XP and levels normally. Its **Corruption-Bound** tag causes HP loss at its faction's turn end when it is not on a corrupted tile. While active, player units show a 🥀 icon, an HP-bar debuff outline, and a red Corruption-Bound tag pill. On death, the Qork explodes to damage units on and adjacent to its tile and corrupt that tile when the underlying terrain permits it. Direct attack damage resolves before deaths, and surviving melee attackers advance before death effects, so the burst can hit an attacker on the Qork's former tile.

## Changelog

### v0.93.1 — Recruitment affordability warning
Recruitment panel now shows 'Not enough resources' when a unit is unaffordable.

### v0.88.6 — Enemy frozen slide animations
Enemy units now play the correct slide and death animation when slipping on frozen tiles.

### v0.88.1 — Mage movement fix
Mage: casting once blocks movement even with multi-cast specialist

### v0.88.0 — Archmage specialist
New Archmage specialist allows Mages to cast 2 spells per turn.

### v0.87.4 — Crystal Tower + Drill Sergeant text
Crystal Tower tech now clearly calls out both the spell and its building unlock, and tech effect chips render friendly building names instead of raw enum values. Drill Sergeant now also grants READY to newly recruited Swordsmen.

### v0.87.3 — Info popup cost lines
Charcoal Kiln and Crystal Cave info popups now show their cost. `BuildingInfoPopup` falls back to `BUILDING_DEFINITIONS[…].constructionCost` when no explicit iron/wood cost is supplied, so the Charcoal Kiln (⛓️0 🪵8) build cost appears in all contexts. A new `crystalCost` prop adds a "Cast: 💎n" line for spell-placed buildings; Crystal Cave is wired to `CRYSTAL_CAVE_CONFIG.CAVE_SPELL_CRYSTAL_COST`.

### v0.63.3 — Orientation pass
Codebase comments and docs now consistently reflect the player-south / enemy-north / lava-advances-northward orientation. See `src/GRID_ORIENTATION.md` for the canonical reference.

### v0.63.2 — AI movement metric (DECISION-L)
AI now uses edge-circle distance for target scoring (was Manhattan). Enemies score diagonal moves equally with axial moves; this matches the player's movement system.

### v0.63.1 (2026-05-12) — Bundle 3 cleanup
Fixed a build-time scope error where `unlockedUnits` was read in the `GridRenderer` component but consumed inside the memoised `TileCellInner` sub-component; the selector is now declared in the correct scope.

### v0.63.0 (2026-05-12) — Bundle 3: Map-layer reactions (MS-21 + MS-22)
Leash-loss defection is checked at the end of the player turn. The player has the full turn to reposition the Mage before the demon defects. The `checkAndDefectLeash` / `sweepLeashes` helpers were extracted from the inline Phase-6 sweep in `spellSystem.ts` and wired into both `gameStore.ts → endPlayerTurn` (Phase-6 sweep) and `enemySystem.ts` (after each enemy unit's action, so demons whose Mage is killed mid-enemy-turn also defect promptly). Crystal Chambers are buildable from the start and show a 🔮 recruitment badge on the map; an active Chamber can recruit a Mage after one of the three Mage path techs is researched. Inactive chambers display the badge while still blocking actual recruitment. The Crystal Chamber building description was updated to reference the recruit cap constant (`MAGE.CHAMBER_UNIT_LIMIT`) instead of a raw number.
