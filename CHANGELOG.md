# Changelog

### v0.139.18 - Spell Book scrolling

The Spell Book now keeps unlocked spells in one vertically scrollable list so later entries remain accessible.

### v0.139.17 - Enemy siege limit

Enemy Lava Siege recruitment now respects a simultaneous global limit while existing units remain in play.

### v0.139.16 - Enemy tactics

Enemy units now value legal player-building capture objectives by route cost, Emberlings use their configured movement budget before exploding, Magma Spyr constructors remain on the build tile, and hostile Towers and Magma Spyrs respect Taunt.

### v0.139.15 - Mage and battle UI

Mages now open unlocked spells from a compact, scrollable Spell Book, enemy XP synchronizes at each event boundary, and Amplification leash lines follow the nearest valid anchor.

### v0.139.14 - Scouting and selection

Strongholds reveal more of the map, revealed terrain offers building guidance, and Next Unit keeps its place across selection changes and turns.

### v0.139.13 - Portals and Riders

Mage Portal endpoints can now be on different rows. Riders have Hit and Run from the start, with old saves normalized without refunds. Crystal Lightning regression tests now compare configurable spell damage without pinning its balance.

### v0.139.12 - Blood Rush recruits

Blood Rush now grants newly recruited units only the donor's transferable actions, without unlocking their other actions or changing ordinary recipients.

### v0.139.11 - Recruitment action lock

Non-READY recruits now use a turn-scoped action whitelist instead of spent flags, with save validation and reset handling that preserve older saves.

### v0.139.10 - Blood Rush trade

Blood Rush can now restore an ally's spent trade action, allowing an eligible unit to trade again without restoring any other spent actions.

### v0.139.9 - Mage trade lock

Mages who complete a Market transaction can no longer cast during the same turn, and spell-target mode now respects that spent action.

### v0.139.8 - Combat tags and knockback

Diagonal melee knockback now follows the attack vector. Corruption consistently suppresses Kill Heal and provider-owned bonuses, while Bloodriders retain their extra attack when an advance reveals a legal target.

### v0.139.7 - Simultaneous deaths

Units killed by the same simultaneous effect now begin their DYING animations together and finish on one shared maximum-duration beat, while dependent Brandmark, cave, burst and knockback sequences keep their causal presentation order.

### v0.139.6 - Crystal bond

A Crystal Drake's linked Crystal Cave now collapses into a ruin when the Drake dies first, including in combat, from advancing lava, or as an Explode sacrifice.

### v0.139.5 - Drake-bonded caves

When a Crystal Drake dies in combat or is sacrificed with Explode, its linked Crystal Cave now collapses into a ruin.

### v0.139.4 - Ghoul counter-kill graves

Ghouls no longer leave a Gravestone for an attacker killed by defensive retaliation unless the victim independently qualifies, while retaining the active attack kill effect.

### v0.139.3 - Brandmark spawn

Enemy melee attackers no longer advance into a fallen Brandmarked defender's tile, allowing its replacement demon to appear there when valid.

### v0.139.2 - Explosion graves

Eligible units killed by Emberling explosions now leave Gravestones on valid death tiles, including during death playback.

### v0.139.1 - B04 economy balance

Construction, recruitment, research, and Market values now use the B04 balance pass across all difficulties, with stronger recovery, infrastructure, and advanced research costs.

### v0.139.0 - Lumber Mill economy and Crossbowmen progression

Far Reach now unlocks Lumber Mill research, which opens construction of a ruin-built Lumber Mill that boosts nearby Woodcutters and gates Crossbowmen research. The Forestry Steward specialist extends Lumber Mill range.

### v0.138.0 - Wood cost rebalance

Wood costs were adjusted for Walled Settlement income, Barracks and Farm construction, and Archer, Rider and Siege Camp upkeep.

### v0.137.13 - Mobile map tap tolerance

Touch panning now starts only beyond a named 10 CSS pixel threshold measured from pointer-down with Euclidean distance, keeping small finger movements as taps while preserving recognized drags, mouse panning, pinch zoom, long presses and swipe inertia.

### v0.137.12 - Next Unit action flow

The Next Unit control cycles through units with legal actions, while End Turn stays available and secondary until no actions remain.

### v0.137.11 - Taunt guidance and combat VFX

Taunt errors now highlight legal Taunt targets, blocked targets use a segmented border, and ranged attacks show weapon-specific projectiles and fire effects.

### v0.137.10 - Defection and Brandmark presentation

Leash defections now show Ember Demons changing sides at the moment they defect, and Brandmark deaths stay in view through the demon's transformation and reveal.

### v0.137.9 - Ghoul tags and Brandmark healing

Ghoul gravestone progression, grave healing and kill healing are now independent transferable abilities where intended. Brandmarked units cannot receive ordinary healing, while actual level-ups still restore their HP.

### v0.137.8 - Retaliation and Pierce

Passive defenders can retaliate at adjacent attackers when eligible. Pierce now respects combat building eligibility and resolves both hits together.

### v0.137.7 - Enemy level-up presentation

Visible enemy level-ups now receive a focused camera beat with a gold burst and level label before playback continues.

### v0.137.6 - Enemy progression timing

Enemy level-ups now resolve after lethal damage and before the next enemy action, keeping enemy levels, stats, and HP synchronized during turn replay.

### v0.137.5 - Unified game data export

Gameplay and AI telemetry recording is enabled by default and can be controlled from regular Options. Victory and defeat screens now export the final save and available telemetry together in one archive.

### v0.137.4 - Trace integration validation

Gameplay trace exports now include machine-readable validation for coverage, roster conservation, resource balances, actions, damage, deaths and recruitment. Rewinds are retained in run metadata.

### v0.137.3 - Recruitment and capacity snapshots

Gameplay traces now record successful paid recruitment with actual costs and source buildings, and capture aligned roster, population, and recruitment-capacity snapshots at turn boundaries.

### v0.137.2 - Building defense against Puncture

Puncture no longer bypasses the base defense of combat buildings, restoring their normal damage reduction and retaliation.

### v0.137.1 - Market crystal trades

The Market once again offers trades that exchange wood or iron for crystals.

### v0.137.0 - Changelog in the main menu

The main menu has a Changelog button that lists player-facing changes by day, opens the newest day and marks unseen entries with an attention badge. The tech tree badge now uses the shared AttentionBadge component.

### v0.136.9 - Player changelog data

Adds the player changelog data with entries back to v0.120.0, its format test, a script that dates entries from git history, and the closeout rules for future player entries. Nothing visible changes in the game.

### v0.136.8 - Lava overview camera

Lava advances and resonance waves share the same overview timing, returning the camera to its previous position before the next event.

### v0.136.7 - Grave Trap burst and Alert immunity

Grave Traps burst in a single wave that stuns affected enemies together. Alert now shows immunity feedback whenever it blocks a stun.

### v0.136.6 - Specialist replacement popup

Market specialist replacements now use the same popup as Cave Monster rewards, showing specialist details, upkeep and the crystal price.

### v0.136.5 - Arrival rule and market restocks

Units must remain on a building or market since the start of their turn to capture or trade. Market restocks now require a trader and end its turn, with refreshed offers and new crystal sell trades.

### v0.136.4 - Brandmarked units cannot be sacrificed

Explode and Blood Rush no longer sacrifice Brandmarked units, and show a reason when one is selected.

### v0.136.3 - Ghoul heals in place and Khyron cost

Heal effects and floaters now follow the healed unit during playback. Crystal Khyrons now require both iron and Arcane Crystals, with the full cost shown when recruiting and in the tech tree.

### v0.136.2 - Basalt Wall artwork

Basic graphics now show the Basalt Wall sprite in place of the pink placeholders.

### v0.136.1 - Basalt Wall fallback and tuning

Basic graphics and devices without WebGL2 now show a fog-aware Basalt Wall using placeholder art until the PNG sprite is available. The terrain tuning panel now includes Basalt Wall controls.

### v0.136.0 - Basalt Wall

The playfield is framed by an impassable Basalt Wall on both sides, with the camera reaching its outer edge.

### v0.135.9 - Loading until the map is drawn

The loading screen now waits for decoded sprites, fonts, status variants and terrain, then fades into a map already centered on the stronghold. Returning to the app covers slow graphics restoration without moving the camera.

### v0.135.8 - Mage upkeep

Crystal Mages, Necromancers and Ember Cultists now cost iron and wood each turn. The HUD, resource breakdown and recruit/unit info show their upkeep, while Crystal Khyron remains free.

### v0.135.7 - Tech and specialist ability pills

Unit panels and recruit previews now list abilities granted by research and active specialists. Hold Ground, To the Front, and Field Chirurgeon light up when their conditions are met.

### v0.135.6 - Unified tag states

Unit tag pills and debuff outlines now share live state rules, Reload applies only after a real attack, and Hit and Run units remain fully colored while their post-attack move is still available.

### v0.135.5 - Connected terrain and grave zones

Diagonal terrain edges now connect with grass taking priority over water and water over canyon. Ember Rot and Grave Blessing render as connected terrain-layer zones with staggered fade-in, fade-out and cross-fades, while the PNG fallback uses flat connected tints.

### v0.135.4 - Autocam result holds

The camera waits for visible combat results, healing, captures and other effects before moving to another location or returning after the turn. Player-started unit and building attacks play without moving the camera. Enemy movement pacing is unchanged.

### v0.135.3 - Bounded camera return

After a lava advance the camera returns to where it was before ending the turn. Camera moves from autocam, dragging, swiping, pinching and zooming now stop at the map edges with only a small margin above and below for the HUD bars.

### v0.135.2 - Turn popup and protection bars

Turn announcements restart for each player turn from turn 2 onward, remain readable above hints, and disappear on time even when turns advance quickly. Units with a visible Arcane Shield bar also show their HP bar at full health, while Stone Skin behavior is unchanged.

### v0.135.1 - Theme conversion IDs

Theme conversion after a Sanctum capture no longer overwrites living units and skips enemies that are tunneling or not recorded on their tile. Loading a save clears stale tile references that could block movement.

### v0.135.0 - Ember Rot and Grave Blessing

Necromancers can imbue Gravestones with Ember Rot to damage Lava units or Grave Blessing to heal eligible allied units. The most recently cast effect applies where their zones overlap.

### v0.134.20 - Last stand and buried traps

Death's Door grants a base attack bonus while it protects a unit. Grave Traps can now be placed under units and trigger at the start of the enemy turn when occupied by an enemy.

### v0.134.19 - Restless graves

Grave Mark now marks an area, Ghoul kills leave Gravestones, and enemies standing on Gravestones lose defense. New wisps and rising animations bring these Necromancer effects to the battlefield.

### v0.134.18 - Numb skeletons

Skeletons can act immediately and take no counter-damage when attacking. Gravestone descriptions now reflect Necromancer spells and existing saves are updated for the new skeleton tags.

### v0.134.17 - Cave reward autosave

Specialists, replacements and robbed crystals from Cave Monster rewards are now part of the autosave written after the fight, so they survive closing the game in the same turn. Finalized Brandmark transformations are saved at the same moment.

### v0.134.16 - Fog pulls back

Revealed clouds now pull back as one billowing front and thin out. Isolated reveals open from their center, reduced motion fades the clouds, and the animation always plays in full.

### v0.134.15 - Pathfinder reveals on capture

Pathfinder now also reveals a Stronghold's zone when the Stronghold is captured, as its description promised.

### v0.134.14 - Ingame texts match the rules

Hints and descriptions for Untrained, Death's Door, corruption, Burning, Khyron Resonance, leashes, Patch Up, Outposts, Brandmark and crystals now describe the actual rules.

### v0.134.13 - Untrained and Homeless update instantly

Untrained and Homeless tags were only refreshed at end of turn or at a few hand-picked events, and animated actions could overwrite the refresh. They are now reconciled after every state update.

### v0.134.12 - Shield and gravestone polish

Arcane Shields now form calm circles around unit sprites, and gravestones settle in place with a rising wisp and a ground-level dust ring.

### v0.134.11 - Lava fire

Objects consumed by lava now blacken beneath flat, silhouette-masked flame fronts with small rising sparks.

### v0.134.10 - Lava and healing camera

Lava advances use the resonance overview zoom, and Chamber Healing pans to the healed units.

### v0.134.9 - Fog and lava

Clouds no longer cover lava, and fog retreat is smoother.

### v0.134.8 - Scout trap artwork

Scout traps now use the newly added trap sprite.

### v0.134.7 - Lava flow

Lava advances as a flowing front, then engulfs buildings and units in fire before they disappear beneath it.

### v0.134.6 - Retreating fog

Clouds now retreat across newly revealed tiles, and PNG fog tiles fade away as their terrain is uncovered.

### v0.134.5 - Lava preview edge

The lava preview band now has a tunable soft, irregular outer edge that blends into the surrounding terrain.

### v0.134.4 - Camera rig

Camera motion now shares a JavaScript frame loop with terrain rendering so the terrain canvas and grid stay aligned during camera moves.

### v0.134.3 - Terrain review fixes

Crystalline terrain now uses the crystalline grass sprite in PNG mode, finished status variants appear immediately, and graphics options explain when WebGL is unavailable or lost.

### v0.134.2 - Terrain tuning panel

Added a developer terrain tuning panel with live local overrides and JSON import and export.

### v0.134.1 - Status on objects

Forest, mountain, building and ruin sprites now receive a static status treatment while standing on frozen, burning, corrupted or crystalline tiles.

### v0.134.0 - Animated terrain

Added a procedural WebGL terrain layer with animated terrain details, tile statuses, lava previews and grid lines. Graphics options now include high quality, battery saver and a basic PNG fallback.

### v0.133.0 - Display options and mage sprites

Added reduce-motion and grid-line display options, made grid lines stay visible across zoom levels, and wired the path-specific Mage sprites.

### v0.132.0 - Chamber Healing

Resonating Crystal Chambers heal nearby allied units after researching Chamber Healing. Summoned units, Mechs and Crystal Caves are unaffected.

### v0.131.0 - Concentration

Mages that take no action for a turn store a charge that pays for an additional spell cast. Concentrated Mages display a charge icon and a brighter aura.

### v0.130.0 - Amplification

Every Mage can bind an allied unit to amplify its spell range until the next leash checkpoint. Amplified units show an antenna icon and a leash line, and linked creatures stay anchored through the carrier or the Mage.

### v0.129.0 - Blood Rush

Ember Cultists can sacrifice an allied unit with unused actions to restore those actions to every allied neighbor. Blood Rush can also restore Mage casts and enables a Mage that has moved to cast again during the current turn.

### v0.128.0 - Blood Frenzy

Ember Cultists can trade half of an allied unit's maximum HP for permanent Berserk. Active Berserk now displays a crimson map pulse and the Berserk icon on every eligible player unit.

### v0.127.0 - Embalm

Necromancers can embalm a living own unit standing on a player Gravestone. The unit becomes permanently Summoned and Embalmed, losing population and Build and Capture use while keeping its level and other traits.

### v0.126.0 - Death's Door

Necromancers can place an own unit under Deathless protection, keeping it at 1 HP against damage for the next full player turn. The protection expires at end of turn and leaves a Gravestone on a valid tile unless the unit follows the Brandmark rule instead.

### v0.125.0 - Grave Mark

Necromancers can mark enemy units to leave an empty player Gravestone when they die on a valid tile. The resulting Gravestones can fuel Necromancer spells and Ghoul consumption, but cannot revive a unit.

### v0.124.0 - Crystalline and Crystallize

Crystal Mages can crystallize a cross of terrain to suppress enemy combat tags. Tile suppression now displays faction-specific icons and tag feedback. Save version 26.

### v0.123.4 - Gravestone appearance

New Gravestones rise through a brief wisp and dust effect after eligible deaths and Explode sacrifices.

### v0.123.3 - Protective layer presentation

Protective layers now share absorb, recharge and break feedback, with Stone Skin appearing in stone color and Arcane Shield retaining its dome and recharge behavior. Unit background effects now resolve through a single priority channel.

### v0.123.2 - Test fixture stabilization

Tests now derive expectations from spawn and unit configuration and use fixed inputs for AI trace goldens, preventing tuned values from causing stale failures.

### v0.123.1 - Back navigation fixes

Back now follows the visible overlay stack, reconciles history guards after reload and Forward navigation, and returns from the AI Trace subpage to Dev Options before closing the overlay.

### v0.123.0 - Back gesture closes overlays

The Android back gesture and browser back close the topmost open popup, panel, or menu page, while forced-choice overlays consume the gesture without action.

### v0.122.1 - Tech tree redesign

Redesigned the tech tree with an opaque basalt background and lava glow, main-menu-style glass controls, a bottom dock with large tabs and a close button, polished nodes and curved edges, and subtle ambient effects.

### v0.122.0 - Arcane Shield

Researching Arcane Studies gives every Mage an Arcane Shield that absorbs damage before Stone Skin and HP and regenerates at the start of your turn while a Crystal Chamber resonates. Adds a shield bar, a unit panel row, and dome, absorb, break and recharge effects. Save version 25.

### v0.121.1 - Spell text corrections

Corrected Explode and Frostcraft descriptions in every supported language to match their targeting and effects. Clarified Transpose, Grave Trap, Frostcraft, and Explode in the README spell table.

### v0.121.0 - Mage path spellbooks

Replaced the generic Mage with Crystal Mage, Necromancer, and Ember Cultist units, each with its own spellbook, path-colored VFX, and HUD identity. All three share Transpose, Frostcraft, Rupture, recruitment costs, stats, and Crystal Chamber limits.

### v0.120.0 - Secular and Arcane tech trees

Split research into Secular and Arcane trees with four magic paths, auto-unlocked Arcane Awakening and Crystal Chamber, path-colored research effects, and localized tree tabs. Arcane base costs now follow depth: Spell Reach 7 to 4, Emberbind 4 to 7, Grave Trap 4 to 7, Grave Warriors 4 to 7, and Corrupted Qork 7 to 10 crystals. Saves below version 24 are no longer loadable.

### v0.119.2 - Bridgebuilder iteration

Bridgebuilders can extend spans from or to existing bridges when their orientations match. Corrected the displayed bridge artwork and made bridges uncapturable by all factions, with enemy AI ignoring them as capture objectives. Updated bridge descriptions in every supported language.

### v0.119.1 - Resonance camera overview

The resonance camera smoothly zooms out to show every playfield column before following the wave, then restores the previous zoom. The temporary overview also clears when playback ends or is interrupted.

### v0.119.0 - W3 Resonance Wave
Resonance now propagates from lava-consumed Chambers or Martyr deaths through connected Chambers and Caves, with per-Cave Drake recruitment, jagged lightning arcs, and a slower hop-tracked camera sequence.

### v0.118.6 - Expanded situational tutorial hints

Generalized the Mage leash hint to cover newly summoned leashed creatures, including Corrupted Qorks. Added seven localized hints for Khyron Resonance and banked Level Ups, Qork corruption and death bursts, Infested spread, shared Mage portals, Ghoul Gravestone progression, and Stone Skin's movement lock. Existing turn, per-save, and global hint limits remain unchanged.

### v0.118.5 - Spell targeting, Taunt and specialist cleanup

Spell casting now hides movement and attack overlays, and Stone Skin cannot target Mechs. Enemy intercepts and cave-monster attacks respect Taunt without forcing movement. Taunt and Infested use the shared tag icon list. Specialist replacements correctly revoke outgoing effects while preserving tags from other sources. Crystal Drake deaths caused by cave loss now show a localized destruction floater and hold the camera long enough to read it.

### v0.118.4 - Crystal Khyron building assimilation and Resonance feedback

Crystal Khyrons now cost 3 Arcane Crystals and can earn their Resonance Level Up by destroying an enemy building or neutralizing an enemy Watchtower. Their Resonance healing triggers camera feedback, the unit panel shows remaining Resonance turns, and capture indicators now include eligible Khyrons and Ghouls. Updated descriptions explain healing, building assimilation, transferable Ranged, and the level cap in every supported language.

### v0.118.3 - Corruption-Bound Qorks and active debuff indicators

Corrupted Qorks now carry Corruption-Bound, the tag that drives their off-corruption HP loss. Player units show the active drain as a withered-flower icon, HP-bar debuff outline, and red tag pill. Existing Qorks gain the tag when older saves load, and all supported languages include the new tag and updated Qork description.

### v0.118.2 - Synchronized Qork bursts and combat impacts

Corrupted Qork deaths now play as a single burst beat with simultaneous damage feedback, grouped victim deaths, and sequential chained explosions. Melee attackers advance onto the burst tile as the Qork fades, while Pierce and Cleave damage and effects now coincide with the primary attack impact.

### v0.118.1 - Simultaneous combat impact and ordered death effects

Unit attacks now apply direct damage together, resolve impact deaths, and advance surviving melee attackers before death effects. Corrupted Qork bursts hit units on their death tile, chain after complete victim death groups, and no longer leave zero-HP survivors or duplicate death events.

### v0.118.0 - Corrupted Qork drain and death burst

Corrupted Qorks now spawn ready to act, lose HP at their faction's turn end when off corrupted tiles, and explode on death to damage adjacent units while corrupting their death tile when terrain permits.

### v0.117.0 - Ghoul iteration

Ghouls now consume Gravestones after moving, gain movement range with each level, and heal for half of a defeated unit's remaining HP when they earn a kill. Their base attack is reduced to 30.

### v0.116.0 - Crystal Khyron Mech and Ranged assimilation

Crystal Khyrons are now Mechs that count toward Crystal Chamber limits, inherit Ranged with its attack range, and can bank one additional level per Resonance up to level 3. Save migration upgrades existing Khyrons and preserves banked progress.

### v0.115.19 - Enemy portal fixes

Rift Lord portals now appear during replay when cast, corrupt their exit tile immediately, and allow player units to walk across either endpoint without teleporting. Enemy teleports still wait when a player unit blocks the exit, and deaths on any portal endpoint no longer leave Gravestones.

### v0.115.18 - AI trace download and menus

AI trace exports now download a JSON file directly instead of opening the share sheet, with download URLs kept alive long enough for the browser to start saving. End screens show a single full-trace export button without trace statistics. Dev Options now keeps current trace statistics, export variants, and finished traces in a dedicated AI Trace submenu.

### v0.115.17 - New sprite artwork

Integrated the new Ghoul, Corrupted Qork, and player Mage Portal sprites into the game.

### v0.115.16 - Crystal Khyron earned upgrades

Crystal Khyrons now earn a persistent Level Up opportunity from their first qualifying resonance kill instead of transforming automatically. Confirmation applies captured transferable tags, now including Build & Capture, increases maximum HP with the standard level bonuses, and restores HP. Khyrons permanently carry Summoned while retaining their special resonance self-heal. Earned upgrades survive resonance expiration, turn changes, and saves. Resonance presentation now visits each surviving player Khyron after the Chambers and Caves, activating its appearance and crystal-blue effect only after the camera arrives.

### v0.115.15 - Scout trap sequencing

Scouts with Set Trap can now move before placing a trap, but placement spends their action and blocks further movement. Trap mode highlights legal placement tiles in gold, including the Scout's own tile, hides movement previews, and restores them on cancellation. Scout Trap damage, stun, death, and consumption now replay together at enemy arrival before the next action, including immediate removal of traps that deal lethal damage.

### v0.115.14 - Final integration audit

Fixed Mage leash visuals to include all leashed summoned units, including Corrupted Qorks. Added regression coverage confirming Infested damage is absorbed by Stone Skin before normal HP.

### v0.115.13 - Corrupted Qork

Added the Corrupted Qork tech and spell, a ranged summoned creature bound to its Mage that defects under the existing leash rules and corrupts its death tile when the terrain permits.

### v0.115.12 - Mage Portal

Added the Portal tech and spell, which creates persistent bidirectional portal pairs that all factions can use, with two-endpoint targeting, movement and AI routing, and Mage death or lava cleanup.

### v0.115.11 - Lava Mold

Added the Lava Mold spell, which infests enemy units, deals damage at the end of each faction turn, and spreads to adjacent units when an Infested unit dies.

### v0.115.10 - Summon Ghoul

Added the Summon Ghoul spell and a Ghoul that levels up and heals by consuming Gravestones, without gaining XP.

### v0.115.9 - Crystal Lightning

Added Crystal Lightning, a Crystal Khyron specialization that fires combat-formula lightning volleys from Crystal Chambers and chains through resonating Chambers.

### v0.115.8 - Stone Skin spell

Added the Stone Skin tech and spell with a separate 50 HP pool, damage absorption across combat and environmental sources, voluntary movement lock, and a separate grid HP bar.

### v0.115.7 - Taunt spell

Added the Taunt tech and spell, permanent unit tag, localized status badge and invalid-target feedback, and shared player and enemy-AI attack targeting rules.

### v0.115.6 - Khyron resonance triggers

Crystal Khyron Resonance is now only active after a new resonance triggers (a Crystal Chamber destroyed by lava or a specialist effect); a Khyron recruited during a running resonance missed the trigger and starts inactive, and the Resonance tag pill shows its active or inactive state.

### v0.115.5 - Bridge sprites

Registered the horizontal and vertical bridge artwork and render each bridge using the sprite matching its orientation.

### v0.115.4 - Crystal Khyron sprites

Registered and preloaded the active and inactive Crystal Khyron sprites, and show the resonating sprite while RESONANCE is active.

### v0.115.3 - Resonance healing

The Resonance tag now also heals its bearer 20 HP at the start of each turn while resonating, and Level 3 Crystal Khyrons now resonate too (without further transformation).

### v0.115.2 - Crystal Khyron

Added the Crystal Khyron tech and unit, recruited from resonating Crystal Chambers for 2 Arcane Crystals; its first Resonance kill transforms it and permanently inherits eight transferable enemy tags.

### v0.115.1 - German catalog and FitText

Reviewed German localization terminology and catalog values, and added responsive text fitting for constrained HUD and menu labels.

### v0.115.0 - German language

German is now selectable in Options and is auto-detected on first launch; English remains the default for other browser languages.

### v0.114.16 - Translation review tooling

Added locale review sheet export and validated import, plus an advisory terminology and catalog report.

### v0.114.15 - Localized main menu and remaining UI

Localized the main menu, app loading states, and unit XP labels for all supported locales. Added locale-aware relative time and storage sizes, prepared the language option in main-menu Options, and enforced the hardcoded-text lint rule.

### v0.114.14 - Localized HUD panels, market, cave rewards and tech tree

Localized HUD panels, market, cave rewards and tech tree for all supported locales.

### v0.114.13 - Localized HUD menus, top bar and info popups

Localized HUD menus, top bar and info popups for all supported locales, added locale-aware number formatting, and prepared the language selector in in-game Options.

### v0.114.12 - Localize gameplay messages

Localized recruit warnings, invalid-target reasons, floaters, popups, income and population breakdowns, and save names for all supported locales.

### v0.114.11 - Localize tech, spell, specialist and hint text

Localized technology, spell, specialist and hint catalogs for all supported locales. Specialist names and descriptions are no longer stored in saves; SAVE_VERSION now migrates version 20 saves.

### v0.114.10 - Localize unit, building and tag text

Moved unit, building, tag, terrain-tag, resource, population, difficulty, and stat text into catalogs translated for all supported locales. Added display names for seven previously unnamed enemy units.

### v0.114.9 - Localization infrastructure

Added the i18n layer, six locale catalogs, catalog QA tests, and a Dev Options language picker. No player-facing text changes.

### v0.114.8 - Clarify target-dependent combat effects

Added a separate Target-dependent section to unit stat details so effects that vary by enemy are not presented as general bonuses or penalties. Assassin's ×4 damage is labeled as applying only against full-health targets. Other active combat modifiers retain their existing display.

### v0.114.7 - Show Assassin and Bloodlust combat effects

Unit stat details now show Assassin's ×4 damage effect when a full-health attackable target is in range, and Bloodlust's ×0.5 base-attack effect while its second strike is available. Both tags highlight while their effect is active; Assassin remains suppressed on corrupted tiles. These action-specific effects are shown separately and do not alter the standing ATK total.

### v0.114.6 - Show Lance Charge attack bonus

Lance Charge now appears as an active attack bonus in the unit stats when the unit has not moved, and its tag highlights while the bonus is available. The display follows combat's CORRUPTED-tile suppression. Other contextual attack bonuses remain displayed; target-dependent Assassin damage and Bloodlust's second-strike penalty are not standing ATK bonuses.

### v0.114.5 - Buildable construction options first

The construction menu now places currently buildable buildings above technology-locked or unaffordable options. Both groups retain the same fixed tile-specific order, and update immediately when resources or research change. Guard previews still require Field Duties; construction rules and costs are unchanged.

### v0.114.4 - Mobile construction focus mode

Opening Construct Building on mobile now hides the selected-unit panel and End Turn until the menu is collapsed. Selection/tile changes and construction-panel dismissal reset expansion so the HUD cannot remain stuck in focus mode. Construction rows use a stable 58 px mobile height with a 215 px scrolling cap: short lists retain their natural height, while four or more choices show three full rows and half of the next row. Desktop, conversion menus, and construction gameplay are unchanged. Added UI contract regression tests and mobile usage documentation.

### v0.114.3 - Explain construction resource shortages

Construction rows now show exactly how much more iron or wood is needed, including technology-locked options and even when hints are disabled or have already been seen. The research diamond sits outside the dimmed row content so it remains fully opaque. This distinguishes insufficient resources from technology locks after researching Field Duties. Building costs and Guard construction rules are unchanged.

### v0.114.2 - Construction previews link to research

Future tile-compatible construction options now remain visible as dimmed, clickable rows with a full-opacity 💎 research badge. Selecting a locked option opens the Tech Tree directly at its required technology, centered above the detail sheet, selected, and highlighted with a three-second animated glow. Units that can gain BUILDANDCAPTURE through research can preview construction while action-ready; their ability technology is shown before any building-specific unlock. Research updates the menu immediately. Actual construction legality, costs, tile restrictions, and action rules are unchanged.

### v0.114.1 - Remove enemy lava boost

Enemy units no longer gain boosted HP or attack based on their spawning building's proximity to lava. Removed the unused lava-boost tag and its unit display indicator; enemy difficulty scaling is unchanged.

### v0.114.0 - Cave specialist rob reward

Cave Monster Specialist rewards now offer Hire/Replace or Rob for 5 crystals; Send Away has been removed from valid Specialist reward flows. Rob grants 5 crystals without recruiting the Specialist, and robbed Specialists remain eligible for future Cave rewards under normal exclusion rules. The reward modal now uses mobile-safe scrolling with visible actions. Added regression tests for reward resolution, crystal mutation, eligibility, and mobile layout.

### v0.113.8 - Simplified cave monster resolution

Merged the redundant cave popup choices for sealing and leaving the cave. Sealing is now the single non-exploration option and clearly indicates that the specialist reward is lost.

### v0.113.7 - Flying units ignore burning terrain

FLYING units no longer take damage while standing on burning terrain. Updated the FLYING tag, burning-terrain tooltip, and burning hint descriptions to document that immunity, and added regression coverage.

### v0.113.6 - Specialist swap popup fits mobile viewports

The Market "Replace a Specialist" popup now fits inside the visible mobile browser viewport, including with three owned specialists. The swap card is a bounded flex column sized with `100dvh` (with a `vh` fallback) instead of scrolling as one long document, the specialist list is the only scrolling region, and `Cancel` sits in a sticky non-scrolling footer with safe-area-aware bottom padding so it is always reachable. The swap header also gained a top-right close control matching the Market panel. Replacement rules, pricing, and the HUD theme are unchanged. Added a layout regression test for a portrait mobile viewport.

### v0.113.5 - Portal occupancy ownership

Enemy units can no longer stack on a portal tile. Teleports now require the entrance tile to be owned by the moving unit and the exit tile to be empty, never clear or overwrite a tile owned by a different unit, and keep a single waiting unit per entrance. Stale pending waiters (removed, moved away, or no longer owning the entrance tile) are cleared, the portal AI no longer offers `MOVE_TO_PORTAL` for an occupied entrance or while another unit is waiting, and the low-level enemy move refuses to write a destination owned by another unit. The animation replay of `PORTAL_USED` and `ENEMY_MOVE` keeps the same occupancy invariant and logs a development diagnostic instead of orphaning the occupying unit. `EMBER_PORTAL_MAX_USERS_PER_TURN` is unchanged; two sequential users per turn still work when the entrance and exit actually clear. Added portal occupancy regression tests with a reusable `expectUnitGridOccupancyConsistent()` assertion.

### v0.113.4 - HIT_AND_RUN exhausted display

Player units with HIT_AND_RUN (such as the Crystal Drake) are no longer dimmed as exhausted right after attacking while their post-attack move is still available and has at least one legal destination. `isUnitDisplayExhausted()` now derives this from the same `getMovableTiles()`/`canUnitMove()` rules used by gameplay; once the post-attack move is used, or if no tile is reachable, the unit is shown as exhausted as before. Gameplay rules, `hasUnitActed()`, and enemy AI are unchanged. Added regression tests.

### v0.113.3 - Transpose terrain legality

Transpose now refuses swaps that would leave either unit on terrain it cannot occupy, such as a non-flying unit landing on ordinary water or an unbridged canyon held by a flying unit. A new shared `canUnitOccupyTerrain()` helper in the movement system models final-tile occupancy (FLYING units ignore canyon and water, bridged canyons are occupiable, player units may stand on frozen water, enemy units never stand on water) and drives normal movement, Transpose target listing, invalid-target reasons, and the authoritative cast check. Tapping such a target shows "Cannot transpose: unit cannot occupy that terrain." and keeps Transpose targeting active without spending a crystal or Mage cast, and same-faction in-range units blocked only by terrain now get a red blocked-target marker during the second pick. Added regression tests.

### v0.113.2 - Emberling description correction

Corrected the Emberling description to explain that reaching lava raises Ember and that its EXPLODE action is available when blocked near player units, rather than implying it explodes automatically on death. Gameplay is unchanged.

### v0.113.1 - Market offers no longer auto-refill

Removed the Market's automatic empty-slot refill. Offers are generated once on first discovery; bought resource trades and bought or swapped specialists leave their slot empty until the player uses a paid or free restock. Dropped `MARKET.AUTO_REFILL_INTERVAL`, `Building.marketRefillCountdown`, and `tickMarketRefills()`; legacy saves that still carry the countdown field load unchanged. Added regression tests covering multi-turn empty slots, manual restocks, and one-time discovery initialization.

### v0.113.0 - AI trace export access

Added run D of the AI trace diagnostics flow. Finished runs now seal and preserve their traces before save-slot cleanup, archived traces are retained in IndexedDB with bounded pruning, Dev Options can export or delete both the active trace and finished runs, and defeat or victory screens now expose the sealed AI trace export button alongside the existing save export.

### v0.112.0 - AI trace score terms

Added run C of the AI trace diagnostics flow. Enemy action scoring now records dominant score terms and contested winner and runner-up term lists without changing AI behaviour, and exports now include the term legend, dominant-term action stats, and a BASE-dominated tuning flag.

### v0.111.0 - AI trace export and badge

Added run B of the AI trace diagnostics flow. Recorded AI traces can now be exported in full, no-terms, or flagged-only modes with embedded config, legends, summaries, action stats, and derived anomaly flags. A new in-game REC badge shows trace activity, opens the export panel, and can clear the current save's trace data.

### v0.110.0 - AI decision trace recorder

Added the run A AI trace recorder: config and code tables, a per-turn collector, movement stop and terrain instrumentation, IndexedDB trace persistence, game-store wiring, and a persisted dev toggle for recording enemy AI decisions. This ships without export UI or score-term decomposition, keeps trace data out of GameState and save migrations, bumps the save database schema to add the dedicated trace store, and adds regression coverage for tracing neutrality and persistence.

### v0.109.3 - Stronghold-based DDA margin

The spawn-budget DDA margin now measures the distance between the lava front and the player's frontmost stronghold instead of the player's frontmost unit. The Dev Stats overlay label was updated to match, spawn-budget tests were adjusted to cover stronghold-based relief, and the package patch version was bumped to 0.109.3.

### v0.109.2 - Sprite link refresh

Linked the newly added Gargoyle, Crossbowman, Market, and portal overlay sprites in the asset registry so they render their shipped art instead of the pink placeholder. Expanded asset preloading to include faction overrides and standalone overlay/active sprites, and bumped the package patch version to 0.109.2.

### v0.109.1 - Spawn Budget System

Replaces per-building spawn probability with a global per-turn spawn budget and fractional accumulator. The enemy now produces a predictable expected number of spawns each turn (zero streak variance) rather than rolling independently per building. Budget is ember-scaled (BASE_BUDGET + ember * EMBER_BUDGET_PER_LEVEL) with MIN_BUDGET and MAX_BUDGET clamps; a contact-gated lava-margin relief term (DDA) reduces pressure when enemy units are close to the player but the frontline is still far from the lava. Spawner selection uses distance-weighted sampling without replacement, with a discoverRadius multiplier for front-line spawners. The fractional accumulator carries unspent budget between turns and is capped at ACCUMULATOR_CAP. Sanctum Collapse spawn freeze no longer blocks accumulation loss (cooldowns still tick during a freeze). Dev Stats overlay shows per-turn budget breakdown, accumulator, and per-spawner weights. Save version bumped to 20 with migration for spawnAccumulator and lastSpawnBudget.

### v0.109.0 - presentation and hint configs moved into config/ folder

Moved five remaining config files from `src/` into the top-level `config/` folder: `uiConfig.ts` to `config/ui.ts`, `renderConfig.ts` to `config/render.ts`, `animationConfig.ts` to `config/animation.ts`, `inputConfig.ts` to `config/input.ts`, and `hintConfig.ts` to `config/hints.ts`. The naming drops the `Config` suffix to match the existing module style. `config/hints.ts` imports from sibling modules (`economy`, `tileStatus`, `buildings`) instead of the barrel. All 22 import statements across 14 consumer files updated to the new paths. `src/gameConfig.ts` remains the barrel for gameplay modules only. Zero export renames, zero value changes. Tests extended in `gameConfigStructure.test.ts` to pin the five new module locations.

### v0.108.0 - gameplay config split into config/ folder

Physically split the monolithic `src/gameConfig.ts` (~2900 lines) into 13 domain modules in a new top-level `config/` folder (map, tileStatus, economy, progression, magic, abilities, units, buildings, tagInfo, tech, specialists, enemyAi, save). `src/gameConfig.ts` is now a permanent compatibility barrel (`export * from '../config/...'`) so all 31 existing consumers keep working unchanged. Zero export renames, zero value changes. `tsconfig.app.json` updated to include the new `config/` directory. Barrel invariant test added to `gameConfigStructure.test.ts`.

### v0.107.1 - gameConfig constant consolidation

Consolidated counter-tag and portal or tunnel balance constants into `ABILITIES`, merged advanced enemy counter recruitment scoring into `AI_RECRUITMENT`, removed dead counter fallback scoring paths, removed the `GAME_CONFIG` aggregate default export, and updated all affected systems and tests to consume the new `ABILITIES.*` and `AI_RECRUITMENT.*` references without gameplay value or description text changes.

### v0.107.0 - Quartermaster specialist

Added specialist spec_26 "Quartermaster". While owned and not dormant, the Quartermaster raises the per-building unit limit of every recruitment building by one (base limit + 1). STRONGHOLD, BARRACKS, ARCHER_CAMP, RIDER_CAMP, and SIEGE_CAMP are all affected. CRYSTAL_CAVE and CRYSTAL_CHAMBER are explicitly excluded. Multipliers such as the Pop Doubling Doctrine still apply to the base limit first; the Quartermaster flat bonus is applied after (e.g. Stronghold with both active: 4 * 2 + 1 = 9). The effect is purely derived at read time via isSpecialistEffectActive and no new persisted state is required.

### v0.106.16 - Test suite green: stale expectations repaired

Repaired stale test expectations by deriving combat-damage assertions from active stats, making frozen-slide pathing deterministic with a constrained corridor, and updating corrupted-heal behavior coverage to the current silent no-op contract.

### v0.106.15 - Lint and build unblocked

Added non-DOM guards for ember level-up VFX, repaired ember counter applyEvent coverage in tests, and removed explicit any casts from garrison overwatch tests to unblock lint and build.

### v0.106.14 - Specialist names and text cleanup

Renamed specialist display names: spec_15 to "Forgemaster", spec_20 to "Deathsworn", and spec_23 to "The Matriarch". Updated related test strings and references.

Removed em dashes from `src/gameConfig.ts` text and reworded the SWORDSMAN_CLEAVE description to follow project text rules. Added a config text-lint test to prevent em dashes in key gameConfig text fields, and a uniqueness/count assertion for specialist names.

### v0.106.13 - Defecting demons swap sides visibly

Leashed Ember Demons now swap to their enemy sprite immediately when they defect instead of waiting for the end-of-turn state commit. The live display-state `LEASH_DEFECT` replay now mirrors the resolved mutation by flipping faction, clearing `controllerMageId`, and removing the `LEASHED` / `SUMMONED` tags as soon as the event is applied.

The defect sequence timing was also adjusted so the camera focus lands first, then the faction swap fires on the same beat as the leash burst pair and the `DEFECT_TO_ENEMY` animation. Hidden replays still apply the state mutation even when their waits and VFX are skipped, keeping the display state coherent.

The `.unit--defecting` VFX now uses a lava-colored flash and glow on the swapped enemy sprite instead of the old hue-rotate fakeout.

### v0.106.12 - Ember counter counts up on flame arrival

The ember counter in the HUD now visually ticks up exactly when the flying flame arrives at the ember element rather than silently at end-of-turn. A new `emberDisplayStore` holds a transient `pendingEmberOffset`; the HUD shows `Math.max(0, ember - pendingEmberOffset)`. Before each VFX flight is launched the offset is incremented by the event amount, and the `onArrival` callback (new optional field on `FlyToHudFlight`) releases it when the flight completes. All fallback paths in `emberLevelVfx.ts` (unresolvable start position, no DOM element found) call `onArrival` immediately so the counter never sticks. A safety-net `clear()` fires after `FLY_TO_HUD_DURATION_MS + EMBER_HUD_OFFSET_GRACE_MS` when the animation queue concludes.

On arrival, the ember HUD button now also receives a strong `hud-target--ember-flash` class (bright orange glow plus scale pop; CSS in `HUD.css`) in addition to the existing lighter `hud-target--pulse`. Duration is controlled by the new `ANIMATION.EMBER_HUD_FLASH_MS` constant (500 ms).

The floater for non-TURN_INTERVAL ember rises is now simply `+${amount} Ember Level` — source prefix removed. The `floater-emberlevel` pulse animation in `GridRenderer.css` now uses the `--emberlevel-floater-pulse-ms` custom property (fed from `UI.EMBER_LEVEL_FLOATER_PULSE_MS = 600`) and includes a scale component for extra pop. The raw `#ffbf66` hex in `GridRenderer.tsx` is replaced with `RENDER.COLORS.EMBER_LEVEL_FLOATER`. A new grace constant `ANIMATION.EMBER_HUD_OFFSET_GRACE_MS` (400 ms) is added to `animationConfig.ts`.

### v0.106.11 - Cave monster acts right after spawning

The cave monster now spawns with all action flags set to false, so it acts in the enemy turn immediately following the player turn in which it was spawned. Previously the flags were set to true at spawn, causing the monster to idle through the first enemy turn and only attack on the second one. The `runCaveMonsterAi` skip guard (`hasUnitActed`) remains in place to prevent double-acting within the same enemy turn loop. The spawn-timing test has been updated to assert an attack event in the first enemy turn.

### v0.106.10 - Charcoal Kiln buffs Deep Mines

The Charcoal Kiln iron bonus now applies to Deep Mine buildings in addition to standard Mines. All three resource-system sites (collection, income preview, and breakdown) have been updated to include the per-kiln bonus for Deep Mines, using the same `CHARCOAL_KILN_IRON_BONUS` value and radius rules. The KILN_BONUS specialist modifier (Ashwright) extends radius and iron bonus to Deep Mines identically. The GridRenderer kiln-mine connection lines now draw for selected Deep Mines, and the HUD building panel shows the kiln buff row for Deep Mines when applicable. Ingame descriptions for the Charcoal Kiln building, the Charcoal Kiln tech node, the Ashwright specialist, and the `CHARCOAL_KILN_IRON_BONUS` and `CHARCOAL_KILN_RADIUS` doc comments have all been updated to say "mines and deep mines". New Vitest tests cover all four required scenarios: collection in-range, collection out-of-range, mixed income preview, breakdown increment count, and KILN_BONUS specialist applied to Deep Mines.

### v0.106.9 - Cinderborn and Berserk stat visibility, active tag pills

CINDERBORN's recruit-time baked ATK bonus is now surfaced in the HUD as a green ATK modifier and its own breakdown row without being re-applied dynamically. BERSERK now contributes a matching green ATK modifier and breakdown row whenever its live/latched condition is active, using the same pre-berserk standing attack basis the HUD already shows for PHALANX, RAGE, and BATTERY. Conditional tag pills now gain an active glow state for live BERSERK and RAGE tags, while corruption suppression still wins and keeps suppressed pills inactive. Added focused regression coverage for the extracted ATK display math and conditional-tag activity helper.

### v0.106.8 - Berserk stays active once triggered

BERSERK now latches permanently per unit after first activation: once a BERSERK unit drops below the HP threshold, the bonus remains active even if the unit later heals above the threshold. Added a persisted `berserkActivated` unit field with v19 save migration backfill, updated combat and damage paths to set the latch when HP is reduced, and added end-of-turn safety sweeps plus regression coverage for combat-triggered latch, heal-after-trigger persistence, and v18 migration behavior.

### v0.106.7 - READY recruits render as actionable

READY-tagged same-turn recruits now use unified exhausted-display logic and no longer render with the toned-down exhausted filter when they can still act (including Drill Sergeant Spearmen and Swordsmen). The exhausted visual decision is now centralized in `isUnitDisplayExhausted` and consumed reactively by the grid unit renderer, with focused regression coverage for READY/non-READY recruit paths, moved-no-targets and attacked exhaustion, and fresh READY gargoyle spawns.

### v0.106.6 - Grave Trap requires an empty gravestone tile

Grave Trap now follows the same empty-tile rule as Raise Skeleton: occupied Gravestones are excluded from valid spell targets, casts on them are rejected, and invalid taps show the "Occupied" reason. Empty Gravestones in range remain valid targets. The Grave Trap spell description now explicitly says the Gravestone tile must be empty.

### v0.106.5 - Trap triggers animate in sequence

When an enemy walks into a Grave Trap or Scout Trap during the enemy turn, the stun/damage floaters now appear after the unit's move animation instead of before it. `checkGraveTrapTrigger` and `checkScoutTrapTrigger` in `movementSystem.ts` accept an optional `events?: GameEvent[]` parameter. On the enemy path (events provided), presentation is emitted as discrete events — `STUN_APPLIED` per stunned unit, `TILE_DAMAGE` (damageSource: `'TRAP'`) for Scout Trap damage, and a new `TRAP_TRIGGERED` event (buildingId + position) that removes the consumed building from the live display state during animation replay. The `STUN_APPLIED` applyEvent handler in `gameStore.ts` now emits the "💫 Stunned" floater so both paths render identically. The `TILE_DAMAGE` applyEvent handler uses the unit's faction for the floater colour so enemy trap victims get the correct orange tint. `TRAP_TRIGGERED` is treated as a fast, non-blocking event in the animation engine. The player path (no events array) is unchanged.

### v0.106.4 - Enemy frozen slide animation

When an enemy unit moves onto a FROZEN tile the slide now animates as part of the event-queue replay, immediately after the move animation, instead of jumping to the slid position at turn end. The out-of-band `setUnitAnimation`/`setTimeout` block and the ghost-VFX block in `moveEnemyUnit` are replaced by a `UNIT_KNOCKBACK` event pushed into the event array. For a slide that kills the unit (lava, canyon, water), a `UNIT_KNOCKBACK` event is pushed followed by `UNIT_DEATH`; the animation engine already handles a `UNIT_KNOCKBACK → UNIT_DEATH` pair with the correct slide-then-die sequence. The player-path slide (direct `setUnitAnimation` in `gameStore.ts`) is unchanged.

### v0.106.3 - Ember level feedback for all sources

Every ember-level increment source now emits `EMBER_LEVEL_UP` (emberling sacrifice, enemy lava death, lava-advance consumption, turn-interval tick, and stronghold capture), so hint H18 and unified feedback trigger consistently. `EMBER_LEVEL_UP` now carries a typed `source` and optional `position` (for turn-interval events). Turn-interval rises are enqueued into the enemy-turn playback queue and the turn announcement popup now shows an additional line, “Ember Level increased,” on the immediately following player turn. Ember gain feedback adds a reusable screen-space fly-to-HUD system: a 🔥 icon now flies along a curved accelerating path from the source (or turn popup) to the ember HUD stat and pulses the target on arrival; source-based ember floaters now use a dedicated pulsating style.

### v0.106.2 - Seal cave without mine

The cave popup "Seal & Build Mine" option is replaced by "Seal": sealing the entrance now dismisses the cave monster (clears hasCaveMonster, removes the activeCaveEncounters entry) without constructing a Mine and without consuming any of the unit's action flags. The BUILDANDCAPTURE player unit on the tile can still move, attack, and build on the same turn after sealing. The Explore option and gating logic (a player BUILDANDCAPTURE unit must stand on the cave tile) are unchanged. The dead `placeMineOnTile` helper in `constructionSystem.ts` is removed as it had no remaining callers.

### v0.106.1 - Rage bonus display respects corruption

The HUD now uses the same RAGE bonus helper as combat, so units on CORRUPTED tiles show no RAGE attack bonus when corruption suppresses that tag. Regression tests cover the shared helper on normal tiles, corrupted player tiles, and the current enemy-unit corruption semantics exposed by `isUnitOnCorruptedTile`.

### v0.106.0 - Crystal income display: Echo Warden and Grave Harvest

Crystal HUD income and the crystal resource popup now include all crystal sources that can apply this turn: base resonating Crystal Chamber income, Echo Warden specialist bonus crystals, and Grave Harvest expected-value crystal income from player-owned Gravestones (shown as fractional expected value, matching other probabilistic displays). The popup now shows source-attributed crystal rows and only shows "No income sources" when no crystal source contributes at all. Gameplay parity is also fixed: Echo Warden bonus crystals no longer apply to disabled Crystal Chambers.

### v0.105.0 - Trapsmith ranged trap placement

Scouts with the Trapsmith specialist now enter a target-selection mode when the "Set Trap" button is pressed, allowing the trap to be placed on any valid tile within `SCOUT_TRAP_PLACE_RANGE` (1) tiles (edge-circle range, own tile included). Valid tiles must have no other unit, no building, no ruin or stronghold ruin, terrain not CANYON, WATER, FOREST or MOUNTAIN, and not lava. The HUD button toggles into "🪤 Choose tile…" mode (matching the bridge-builder pattern) and can be cancelled. The pending mode is cleared on unit deselection, selection change, end turn, spell cast, and all other cancel paths. `isTrapTileClear` in `unitActions.ts` was reworked to accept `(state, x, y, placingUnitId)` and encode the full validity rules; new helpers `getTrapPlacementTargets` and `explainInvalidTrapTarget` support target highlighting and invalid-reason floaters in GridRenderer. Save migration v18 is extended with a `pendingTrapSetterId` backfill (no version bump).

### v0.104.0 - Hearthsteward split and Estate Warden

Hearthsteward now grants +1 farmer capacity per Farm only, while the new Estate Warden specialist grants +1 noble capacity per Patrician House. Housing-cap calculation now applies those specialist bonuses independently per building type, so doctrine doubling still uses the correct per-building flat bonus. Regression tests cover the split housing-cap behavior and confirm Estate Warden enters the specialist offer pool.

### v0.103.1 - Spawn sickness for enemy spawns

Enemy units spawned during the enemy turn now receive shared spawn action-flag initialization that enforces spawn sickness by default and only grants immediate action when the unit has the READY tag. Ember Nest Emberlings now spawn fully exhausted on their spawn turn, preventing same-turn EXPLODE actions, then correctly become available on the following enemy turn after the normal end-of-turn reset. Enemy recruitment and Ember Demon enemy-spawn paths were routed through the same helper so READY-tag behavior stays consistent across enemy spawn sites.

### v0.103.0 - Market discovery offers and cave loot exclusion

Markets now keep their rolled slot counts but start with empty offer slots until the market tile is discovered; on first reveal, offers are initialized from live state so already-owned specialists are excluded. Automatic refill and manual restock now operate only on initialized discovered markets. Cave-monster specialist rewards now exclude any specialist currently offered in market specialist slots. Save migration v18 backfills MARKET offer initialization state so unrevealed markets load with hidden offers while revealed markets keep their offers.

### v0.102.0 - Riftworm dig-in restrictions

Riftworms can no longer start a tunnel from a tile occupied by a building, a ruin, a stronghold ruin, FOREST terrain or MOUNTAIN terrain. Movement onto those tiles is unaffected: only the dig-in action is blocked. The implementation splits `isTileValidForTunnel` in `tunnelSystem.ts` into a lax restore helper (`isTileValidForRestore`, used when placing an aborted worm back on the map) and the strict dig-in check (`isTileValidForTunnel`, which adds ruin, FOREST and MOUNTAIN blocks on top of the restore check). `isTileFreeForUnit` (used by `_abortTunnel`) now delegates to the lax helper, so abort-restore correctly places worms back on FOREST, MOUNTAIN and ruin tiles. The redundant FOREST and MOUNTAIN checks inside `isTileValidForEmergence` are removed since they are already covered by the updated `isTileValidForTunnel`. New tests in `src/__tests__/tunnelDigIn.test.ts` cover: dig-in rejected on FOREST, MOUNTAIN, ruin and building tiles; abort restore onto a FOREST start tile; and regression guards confirming emergence still refuses FOREST and MOUNTAIN targets.

### v0.99.0 - Fieldwork Outposts cost wood and say so

Fieldwork now requires 4 wood to place an Outpost. `fieldworkUnit` in `gameStore.ts` checks `state.resources.wood >= 4` (reading `BUILDING_DEFINITIONS.OUTPOST.constructionCost.wood`) before proceeding and deducts the cost on success. The HUD "Build Outpost" button now shows a 🪵4 cost badge using the same `hud-spell-btn-cost` pattern as Build Bridge; it is disabled and shows a "Not enough wood" warning when the player cannot afford the action. The confirm step also displays the wood cost. The FIELDWORK tech node description, the FIELDWORK unit tag tooltip, and the Outpost building description all now state the 4-wood cost. The `canUnitFieldwork` doc comment that incorrectly said "Watchtower" has been corrected to "Outpost". Regression tests in `src/__tests__/fieldworkCost.test.ts` cover: insufficient wood (unit survives, no building, resources unchanged), sufficient wood (unit consumed, Outpost placed, wood deducted), and the exact-cost boundary case.

### v0.98.10 - Drill Sergeant recruits render as ready to act

Units spawned with the READY tag (granted by the Drill Sergeant specialist to Spearmen and Swordsmen) no longer render with the exhausted/toned-down visual filter on the turn they are recruited. The `isExhausted` check in `GridRenderer.tsx` now gates the recruit-turn dimming on `!unit.tags.includes(UnitTag.READY)`, matching the existing spawn logic that clears `hasMovedThisTurn`/`hasAttackedThisTurn` for READY units.

### v0.98.9 - XP display matches granted XP; level-up healing verified

Attack events now carry `attackerXpGained` and `defenderXpGained` that reflect the amount `grantXp` actually granted, not merely whether the kill condition was satisfied. A new `canGrantXp` helper in `levelSystem.ts` replicates `grantXp`'s MAX_LEVEL early-return check; all six emit sites in `gameStore.ts` and `enemySystem.ts` (PLAYER_ATTACK, UNIT_ATTACK_BUILDING, ENEMY_ATTACK melee, ENEMY_ATTACK ranged, cave-monster attack, and preventive-strike overwatch) now gate XP-gain fields on this check. This removes the visible XP flicker where `applyEvent` would optimistically add XP to the display unit that the resolved state never granted, before snapping back at turn-end sync. Repro tests in `src/__tests__/xpGranted.test.ts` verify: (a) a level-1 unit with 7 banked XP shows `canLevelUp` semantics and `applyLevelUps` restores HP to the new `maxHp` on every level gained, ruling out the "level 3 without heal" hypothesis via `applyLevelUps`; (b) `grantXp` refuses additional XP when the unit already qualifies for MAX_LEVEL, with `canGrantXp` returning the correct boolean on either side of the threshold; (c) applying level-up boosts while UNTRAINED and HOMELESS tags are active heals to the new `maxHp`, and revoking both tags afterwards round-trips ATK and DEF without corrupting HP.

### v0.98.8 - Riftworm exits avoid resources and other worms' exits

Riftworm emergence targeting now uses an emergence-specific tile validator in `tunnelSystem.ts`. Planned exits still require the existing dig-in safety checks, and now additionally reject `FOREST`/`MOUNTAIN` tiles plus any tile already reserved as `tunnelPlannedEmergence` by another tunneling worm (`DIGGING_IN`, `UNDERGROUND`, or `EMERGING`). This validator is now used for initial exit planning, fallback exit search, and all emergence revalidation steps. Regression tests in `src/__tests__/tunnelSystem.test.ts` cover resource-terrain skipping, cross-worm exit de-duplication, and the self-plan allowance case (a worm is not blocked by its own planned exit record).

### v0.98.7 - Reload debuff covered by regression tests

Regression tests confirm the Crossbowman RELOAD debuff is fully implemented. All three test axes pass on v0.98.0+: (a) an enemy attacking a fired Crossbowman (`hasAttackedThisTurn: true`) deals damage matching the `calculateCombatFromStats` formula with halved DEF; (b) an unfired Crossbowman takes full-DEF damage; (c) the display-penalty helper (`computeReloadDefPenalty`) returns `floor(effDef × 50%)` when fired and 0 otherwise. Two stale stat/cost assertions in the test file (ATK 70 → 65, iron cost 6 → 4) were corrected to match the current `gameConfig.ts`. The feature could not be reproduced as broken; this patch hardens it with the tests described in VG-10.

### v0.98.6 - Trading consumes the unit's whole turn

After trading at a Market the unit can no longer move or attack during the same turn. `hasTradedThisTurn` is now checked in `canUnitMove`, `canUnitAttack`, and every sibling action gate (`canUnitCapture`, `canUnitConstruct`, `canUnitHeal`, `canUnitFieldwork`, `canUnitBuildBridge`, `canUnitSetTrap`, `canUnitExtinguish`) in `unitActions.ts`. The Market building description in `gameConfig.ts` has been updated to reflect this rule. `canUnitTrade` already required `!hasMovedThisTurn`, so the move-then-trade path was already blocked; this patch closes the trade-then-act direction.

### v0.98.5 - Gargoyle uses missing-sprite placeholder

Gargoyle no longer reuses the Skeleton unit art. `GARGOYLE` in `assetRegistry.ts` now uses the intentional missing-sprite convention (`''`), so the pink placeholder is shown until dedicated Gargoyle art lands at `/sprites/units/Gargoyle_100px.png`.

### v0.98.4 - Bridges can end on frozen water

Bridge builders may now target a canyon even when the far-side endpoint is water, as long as that water tile is currently frozen. The shared bridge-target validation in `unitActions.ts` now treats frozen water as a valid player-walkable far side, so both the UI target list and `buildBridge` accept the placement. If that frozen endpoint later thaws, the bridge can legitimately end at unwalkable water; that is accepted behavior.

### v0.98.3 - Unit sprite fallback no longer leaks to the next unit on a tile

When a unit sprite fails to load, that fallback state now resets when the tile's occupant changes. `UnitBadge` in `GridRenderer.tsx` now mirrors the existing building-sprite pattern by tracking the previous sprite path and clearing `unitSpriteError` whenever a different unit sprite path is rendered, so a melee attacker that advances onto a dead placeholder-sprite unit's tile keeps its own sprite instead of inheriting the pink fallback.

### v0.98.2 - Buildings that slay cave monsters now grant the specialist reward

Killing a cave monster with an Outpost, Watchtower, or Crystal Tower now opens the specialist hire modal. Three paths were missing the `CAVE_MONSTER_KILLED` event and encounter cleanup: (a) `buildingAttackUnit` in `gameStore.ts` (player-turn building attack), (b) `triggerPreventiveStrike` in `enemySystem.ts` (player siege unit reaction shot during the enemy turn), and (c) `triggerGarrisonOverwatch` in `enemySystem.ts` (Watch Captain building overwatch during the enemy turn). Each path now mirrors the unit-attack pattern: if the killed defender is a `CAVE_MONSTER`, its `activeCaveEncounters` entry is removed from the resolved state draft and a `CAVE_MONSTER_KILLED` event is pushed after `UNIT_DEATH`.

### v0.98.1 - Game music stops when returning to the main menu

Returning to the main menu from a running game no longer leaves the game track playing in parallel with the menu theme. A new `stopGameMusic` function is called synchronously at the start of every exit path (the HUD return button, and the Main Menu buttons on the GameOver and Victory overlays), guaranteeing the audio element is paused and its source cleared before any async save work or screen transition begins. The existing pointerdown/keydown resume-handler race is also closed: the handler now checks that the current screen is still `GAME` before resuming playback, so a tap that simultaneously triggers the exit and an autoplay-unblock can no longer restart the audio mid-transition.

### v0.98.0 - Invalid spell and ability targets explain why

Curated invalid-target floaters now explain a small whitelist of easy-to-forget exclusions while leaving every other invalid tap silent. Transpose second-pick faction mismatches, Brandmark exclusions, Explode's mage exclusion, Frostcraft terrain failures, heal exclusions, and blocked bridge endpoints now show targeted reasons. The existing Occupied floaters for Emberbind and Raise Skeleton are unchanged in behavior and now come from the same shared helper path.

### v0.97.16 - Population stats in the top bar open info popups

Population stats in the top bar open info popups. The farmer (🌾) and noble (🎖️) stats are now tappable buttons that open a `PopulationInfoPopup` showing: current used/capacity, a capacity-source breakdown (Farms, Patrician Houses, Stronghold with doctrine-adjusted max caps), and a unit-usage breakdown grouped by unit type. The breakdown logic lives in a new `computePopulationBreakdown` helper in `resourceSystem.ts`; the popup follows the memoization pattern of `ResourceInfoPopup`. Unit tests for the helper verify that capacity entries sum to `computePopulationCapacity` and usage entries sum to `computePopulationUsage`.

### v0.97.15 - Bloodlust charges clear correctly and survive melee advances off corrupted ground

Bloodlust charges now clear correctly when a kill leaves only neutral structures in follow-up range, and they still survive melee advances off corrupted ground when the destination tile is clean. Shared target-eligibility logic now keeps Bloodlust follow-up checks aligned with normal attack targeting for both unit kills and building kills. Regression coverage verifies neutral Market/Watchtower no-dangle cases plus corrupted-tile grant/suppression behavior.

### v0.97.14 - Autocam tracks Crystal Drake deaths on every cave-loss path

Autocam tracks Crystal Drake deaths on every cave-loss path. The enemy `ATTACK_BUILDING` turn path now captures `getRoostedUnits` before calling `resolveAttackOnBuilding`, and emits `UNIT_DEATH` events for any bound drakes after `UNIT_ATTACK_BUILDING` if the building was destroyed. The cave-monster return-home path likewise captures roosted units before `cleanupRoostedUnits` and emits `UNIT_DEATH` before `CAVE_MONSTER_RETREAT` so the camera pans to the drake death before the retreat. The `applyEvent(UNIT_DEATH)` handler already tolerates missing units with an `if (unit)` guard, preventing any double-death. Two new Vitest cases (C and D in `crystalCave.test.ts`) verify both paths.

**Remaining silent paths** (no `GameEvent[]` reachable without signature refactoring, deferred):
- `captureSystem.ts` destroy contexts (~261, ~369, ~497): called from player-action paths where the caller holds no event array; the drake is still removed from state via `cleanupRoostedUnits`, just without a camera event.
- `combatSystem.ts` building-dead branches (~1696, ~2039): inner helpers with no outEvents param; the ATTACK_BUILDING caller (enemySystem.ts) now covers the enemy-turn case.

### v0.97.13 - Spell popups show cast cost; cast cost is a named constant

Spell popups show cast cost; cast cost is a named constant. `SpellInfoPopup` now renders a "Cast: 💎n" header line (using `MAGE.SPELL_CAST_CRYSTAL_COST`) for every spell, matching the style already used in `BuildingInfoPopup`. A new `MAGE.SPELL_CAST_CRYSTAL_COST: 1` constant replaces the raw `1` literals in `spellSystem.ts` (both the guard check and the deduction paths for TRANSPOSE and all other spells) and in the HUD spell-button cost badges. Both `BuildingInfoPopup` crystal-cave paths already reference `CRYSTAL_CAVE_CONFIG.CAVE_SPELL_CRYSTAL_COST` and are unchanged.

### v0.97.12 - Pierce never harms friendly or neutral structures

Pierce now consistently damages only opposing-faction targets behind the primary defender in both pierce paths (`resolveAttack` and `resolveAttackOnBuilding`). Added regression coverage for friendly rear units/buildings (VFX-only `PIERCE_DAMAGE` with amount 0), hostile rear-unit secondary damage scaling, enemy-attacker same-faction rear safety, and neutral rear-structure immunity.

### v0.97.11 - Recruitment panel explains exactly what blocks a recruit

Recruitment panel explains exactly what blocks a recruit. Each blocked recruit option now shows a specific warning: missing resources name the exact shortfall with current/required amounts (e.g. "Not enough iron (need 12, have 7)"); crystal-cost units report the crystal gap analogously; population shortage already showed specific messages and is unchanged; and when the recruitment cap is the blocker, the option itself shows "Unit limit reached (X/Y), build another <building name>" (or "This cave already hosts a Crystal Drake" for Crystal Caves). Only the blocking condition is shown per option (priority: resources → population → cap).

### v0.97.10 - Blocked emberlings shuffle forward instead of freezing

Blocked emberlings shuffle forward instead of freezing. When `findBfsPath` returns an empty path (all direct routes occupied), `moveEnemyUnitToward` now attempts one greedy step: it picks the free neighbour with the smallest Chebyshev distance to the target, breaking ties randomly. Lava tiles are never entered via this path — `SACRIFICE_TO_LAVA` remains the only intentional lava entry.

### v0.97.9 - Consistent autocam pacing for tick damage and heals

Consistent autocam pacing for tick damage and heals. TILE_DAMAGE, UNIT_HEAL, and CORRUPTION_APPLIED animation blocks now wait `POST_ACTION_IDLE_MS` after applying the event (when the tile is visible), matching the dwell time every other event type receives and preventing the camera from rushing past floaters and VFX.

### v0.97.8 - Kindler fire beam now advances toward its target

Kindler fire beam now advances toward its target. The FIRE_SPIT line VFX uses a draw-on stroke-dashoffset animation so the beam visibly grows from the attacker to the target over the first 60% of its duration, then holds and fades. The beam is recoloured to the lava palette: bright orange core (`#FF7A3A`) with gold inner glow and deep-red outer shadow.

### v0.97.7 - Cave monster spawn-turn follow-up regression coverage

Cave monsters attack reliably the round after spawning. Added a regression test that exercises the full `exploreCave` spawn path, verifies the monster skips its spawn-turn enemy phase, confirms its action flags are reset afterward, and then confirms it attacks on the following enemy turn.

### v0.97.6 - Burning-tile visual timing fix

Burning tiles ignite visually at the attack beat. Enemy attack event emission now captures the defender tile status directly before attack resolution and uses that value for `tileBurningPosition` diffing, closing a Kindler enemy-attack path where the instant burn visual update could be skipped until resolved-state commit at enemy-turn end.

### v0.97.5 - Terrain panel reachable by tapping through unit and building

Tapping the same tile now cycles through all occupants before returning to the first. A tile with a unit and a building cycles unit → building → terrain → unit. A building-only tile cycles building → terrain → building. A unit-only tile cycles unit → terrain → unit. The terrain step was previously skipped.

### v0.97.4 - Stronger corrupted-tag feedback flash

The CORRUPTED tag pill now flashes three times with strong red contrast (saturated background, bright text, wide glow, slight scale pulse) over 1.6 s when the player closes a corruption-disabled tag popup, making the feedback significantly more noticeable.

### v0.97.3 - Fog-aware autocam for enemy portal teleports

Enemy portal teleports now respect fog-of-war endpoint visibility. The portal autocam selects the entrance only when that tile is revealed, otherwise it focuses the revealed exit. PORTAL_USED animation playback is now a fog-aware two-beat sequence: entrance VFX is shown only on revealed entrance tiles, and exit camera/VFX playback is shown only on revealed exit tiles. Unrevealed endpoints no longer receive camera pans or portal VFX.

### v0.97.2 - Flying units no longer ice-slide

Enemy FLYING units (such as Gargoyles raised by the enemy) were incorrectly ice-sliding when the AI moved them onto a FROZEN tile. The enemy movement path in `enemySystem.ts` now mirrors the guard already present in `movementSystem.ts` and `combatSystem.ts`: a FLYING tag check skips the `resolveSlide` call entirely. The slide-destination preview in `GridRenderer.tsx` also gains a FLYING guard so that a selected FLYING player unit never shows a phantom slide highlight. The FROZEN terrain tag description now notes that flying units do not slide.

### v0.96.0 - Situational Hint System

Volcanae now includes a first-time-encounter hint system to help new players learn the game. Twenty contextual hints (H01 to H20) fire automatically on their first relevant encounter: building placement guidance, economy warnings (homeless/untrained units), lava advance, ember level ups, combat rules, tech tree prompts, crystal chamber resonance, and Emberbind leash mechanics. Each hint appears as a dismissable banner overlaying the resource top bar, with a "More" toggle to expand a detailed explanation.

Hints are shown at most once per savegame and at most twice globally across all savegames. A global "Show hints" toggle is available in both the New Campaign panel (before starting a game) and the in-game Options overlay. The Options overlay also provides a "Reset hint counters" action that restores global availability without affecting per-save seen history. Save data is upgraded to version 16; saves from version 15 and earlier are automatically marked as having seen all hints and will never show any hint.

## Unreleased

### Fix: Continue / autosave silently discarded in-game progress

- Autosave paths pass a snapshot of the live Zustand store, which mixes the
  store's action *functions* into the same object as the serializable
  `GameState`. IndexedDB's structured clone threw a `DataCloneError` on the
  heavy `saveData` write, while the `saveMeta` write (queued first in the same
  transaction) still committed. The result: a slot's metadata advanced every
  turn (so the Continue button showed the latest turn), but the full state
  record stayed frozen at the last cloneable save (turn 1). Pressing Continue —
  or Load — then resurfaced that stale turn-1 state, appearing to start a brand
  new game.
- Fix: `saveSlotStrict` now strips function-valued properties from the state
  before writing, so every save path (autosave, manual save, return-to-menu)
  persists a clean `GameState`. Added `fake-indexeddb`-backed round-trip
  regression tests in `saveRoundTrip.test.ts`.

### Specialist system complete — 18 new specialists + migration (v0.95.0)

Completed the full specialist roster (spec_07 – spec_24). All 24 specialists are
eligible in both the cave-monster reward pool and the Market specialist slot.
Idle-heal only triggers for wholly-inactive units; the auto-cam visits each healed
unit. Every specialist applies its effect on acquire and reverts it on loss (except
documented birth-time effects: CINDERBORN, and POP maxHp/cost for existing units).
No specialist stacks with itself.

**New specialists (SP-07 → SP-24):**
- **Ashwright** (spec_07): Charcoal Kilns gain radius + iron bonus.
- **Trapsmith** (spec_08): Scouts can place a Scout Trap. Non-flying enemies that enter take damage + stun, then it is consumed. Flyers pass safely.
- **Watch Captain** (spec_09): Garrisoned towers fire a preventive shot when an enemy enters range.
- **Cinder Warden** (spec_10): Scouts can extinguish BURNING / CORRUPTED tiles within radius.
- **Farsight Marshal** (spec_11): Scouts gain RANGED tag and bonus attack range.
- **Tramplelord** (spec_12): Riders gain KNOCKBACK — on hit, target is pushed one tile. Lava kills any pushed unit; non-flying units die on canyon/water; frozen tiles trigger an ice-slide; units and occupied buildings block the push.
- **Hellbinder** (spec_13): Summoned units gain RAGE and CLEAVE tags.
- **Hearthsteward** (spec_14): Farms and Patrician Houses house extra residents.
- **Emberforged** (spec_15): Units recruited near the lava front gain CINDERBORN (+ATK, immune to BURNING). Birth-time only.
- **The Martyr** (spec_16): When one of your units is consumed by lava, surviving Crystal Chambers begin resonating.
- **Bombardier** (spec_17): Siege units gain BATTERY — each adjacent friendly unit grants stacking ATK bonus.
- **Echo Warden** (spec_18): While resonating, Crystal Chambers near the lava front produce bonus crystals.
- **Wallbreaker** (spec_19): Archers deal bonus damage to buildings.
- **Last Stand** (spec_20): Archers gain BERSERK — ATK surges when HP falls below threshold.
- **Pathfinder** (spec_21): Capturing an enemy Stronghold immediately reveals its full zone.
- **The Sundered** (spec_22): Mages unlock **Rupture** — halves target's current HP, never kills, costs 1 crystal.
- **The Multitude** (spec_23): POP_DOUBLING_DOCTRINE — doubles housing/unit caps after flat bonuses; halves recruit cost and spawn HP (ceil) for new units only.
- **Field Chirurgeon** (spec_24): Player units that took no action this turn are healed before the enemy turn. Auto-cam visits each healed unit.

**Save migration v14 → v15:** backfills `trapDamage` (undefined) and
`resonanceCrystalBonus` (false) on all existing building records.

### Deathmender rework + Gargoyle unit (v0.94.0)
- Deathmender specialist reworked: Spearmen, Scouts, and Guards now leave Gravestones on death, and the player can raise a flying Gargoyle (FLYING melee, 90 HP / medium ATK/DEF) from any player Gravestone for 1 crystal. Replaces the old REVIVABLE/revive behavior, which is now covered by the Mage's Raise Skeleton spell.
- New GARGOYLE unit (placeholder sprite reuses Skeleton art). Raise Gargoyle (gravestone-panel button) and Raise Skeleton (Mage spell) coexist when both are unlocked.

### Crossbowman iterations (v0.93.4)

- Crossbowman Reload debuff now applies in both unit stat panels: DEF penalty is reflected in live stat modifiers and shown in red like other debuffs.

### Main menu iterations (v0.93.3)

- Main menu options volume sliders now clear mute state when adjusted, so menu music responds immediately after returning from a muted in-game session.
- Options no longer expose a manual durable-storage request; the install-app button is always shown in the storage note and is disabled once the PWA is already installed.
- Difficulty descriptions now describe lava pace instead of resource yields.

### Main Menu + Multi-Slot Save System (v0.93.0)

- **Main Menu**: cold start now lands on a pre-game main menu (black/red theme) instead of
  auto-resuming a game. Panels: `ROOT` (Continue / New Game / Load Game / Options), `NEW`,
  `LOAD`, `OPTIONS`. Panels animate on navigate (forward: slide-in from right + fade; back: from
  left + fade, ~220 ms ease-out). All visual constants live in `MainMenu.css` CSS custom
  properties.
- **IndexedDB multi-slot saves**: `saveSystem.ts` rewritten with a lightweight metadata store
  (`saveMeta`) and a full state store (`saveData`). Listing 100 saves never deserializes 100
  game states. Up to `SAVE.SLOT_CAP` (100) manual slots. Slot names default to
  `Campaign N` (lowest unused integer).
- **New Game**: named slot flow with difficulty selector and a "World generation (coming soon)"
  stub. Slot cap reached → inline notice + link to Load/Delete panel. `requestPersist()` called
  after first successful start.
- **Load Game**: scrollable slot list, `SAVE.SLOTS_PER_PAGE` (10) per page; pagination hidden
  at ≤10 saves. Each row: name, turn, difficulty, relative timestamp, Load / Delete (confirm
  step) / Export actions. Incompatible-version slots shown greyed with disabled Load. Import
  from file (`.volcanae.json`).
- **Best-effort persistent storage**: Options panel shows storage status from
  `navigator.storage.persisted()`, "Request durable storage" button when not persisted, A2HS
  install note when available, usage readout from `navigator.storage.estimate()`.
- **Export / import**: `exportSlot(id)` → JSON Blob download; `importSlotFromFile(file)` →
  new slot. Round-trip guaranteed. Exported save filename: `<name>.volcanae.json`.
- **Legacy migration**: `migrateLegacyIfPresent()` imports any existing `volcanae-save`
  localStorage save once as "Imported save" on first menu mount; legacy key left intact.
- **Autosave**: each game owns one IDB slot for its lifetime (`activeSaveId` in `menuStore`).
  Autosave fires on `PLAYER_TURN`, `GAME_OVER`, and `VICTORY` phase transitions (fire-and-
  forget, slot name preserved).
- **In-game return to menu**: `🏠 Main Menu` button in the in-game Options overlay. For active
  games: autosaves then returns. For terminal (GAME_OVER/VICTORY) games: deletes the slot then
  returns.
- **Finished-game deletion**: reaching GAME_OVER or VICTORY still autosaves (so a force-quit
  shows the end overlay on Continue). The slot is deleted only when the player explicitly leaves
  via "New Game" or "Main Menu" in the end overlay. Finished games never linger in the Load list.
- **End overlays reworked**: GameOverOverlay and VictoryOverlay now have `🔄 New Game` (→ NEW
  panel), `🏠 Main Menu`, and `📤 Export Run` buttons instead of the old single Play-Again.
- **Menu music**: dedicated `MENU_TRACK` constant added to `musicSystem.ts`
  (`Menu Theme - Dreams of Tomorrow.mp3`). Plays on loop while the menu is visible; respects
  volume/mute; stops on game start. Game music (`useMusicPlayer`) only runs inside the `<Game/>`
  component, not on the menu.
- **App refactor**: `App.tsx` no longer calls `initGame()` on mount. Subscribes to
  `useMenuStore(s => s.screen)` to render `<MainMenu/>` or `<Game/>`. Game music, animation
  engine, and turn popup live inside the new `<Game/>` component.
- **New config section**: `SAVE` constants added to `gameConfig.ts`
  (`SLOT_CAP`, `SLOTS_PER_PAGE`, `NAME_MAX_LENGTH`, `DEFAULT_NAME_PREFIX`, `LEGACY_KEY`,
  `IDB_NAME`, `IDB_VERSION`, `STORE_META`, `STORE_DATA`, `EXPORT_FILE_EXT`).
- **Graceful degradation**: if IndexedDB is unavailable (e.g. private mode), the menu still
  renders and shows a non-blocking notice; New Game may still start an unsaved session.

### Crossbowman fixes (v0.92.1)

- Crossbowman: fixed all-caps name label; Reload DEF penalty now shown in red in the unit
  stat panel like other debuffs.

### Crossbowman unit (v0.92.0)

- New player ranged unit: **Crossbowman** — armor-piercing precision shooter recruited from the
  Archer Camp.
- **Stats:** 100 HP, 70 ATK, 35 DEF, 1 move range, 2 attack range. Cost: 6 iron + 12 wood.
  Population: 1 farmer. Shares the Archer Camp's `unitLimit` with archers.
- **Tags:** `RANGED`, `RELOAD`, `PUNCTURE`, `BUILDANDCAPTURE`.
- **PUNCTURE** (existing tag): ignores the target's defensive bonuses; stuns heavily-armored
  targets (base DEF > 60) for 1 turn.
- **RELOAD** (new tag): after the crossbowman fires, its effective DEF is reduced by 50% until
  the start of its next turn. Implemented by reading the existing `hasAttackedThisTurn` flag —
  no new saved state.
- **Unlock:** new tech node `CROSSBOWMEN` (requires `FAR_REACH`, cost 2) in the ranged branch.
- **Cover sharing:** the existing `COVER` tech now also grants the `COVER` tag to crossbowmen
  (ranged counter-attack immunity).
- Added `RELOAD_DEF_PENALTY_PCT = 50` tunable constant in `gameConfig.ts`.
- Sprite placeholder: `Crossbowman_100px.png`.

### Bridgebuilder scout tech + Bridge building (v0.91.0)

- Added **Bridgebuilder** tech node (scout branch, requires `BIG_EYES`, 3 crystals): grants
  `UnitTag.BRIDGE_BUILDER` to all scouts and unlocks `BuildingType.BRIDGE`.
- Scout with `BRIDGE_BUILDER` can instantly build a **Bridge** (8 wood) on a single canyon tile
  that lies directly between two land tiles (scout→canyon→land colinear, orthogonal only).
  Reuses `hasConstructedThisTurn`; one bridge per scout per turn.
- **Direction-locked passability**: bridges have an orientation (`EW` or `NS`). Voluntary
  movement across an EW bridge is allowed E↔W and via all four diagonals; entry/exit N↔S is
  blocked. NS bridge mirrors this (N↔S allowed, E↔W blocked).
- **Forced movement** (slide/knockback/melee-advance) catches the unit on the bridge regardless
  of direction — the directional rule does not apply to forced moves.
- Everyone (player and enemy) may cross a bridge under the same directional rules.
- **No adjacent bridges**: a canyon tile and all 8 of its neighbours must be bridge-free for a
  new bridge to be placed there.
- Bridge is a neutral building (`faction: null`, `combatStats: null`, `destroyBehavior: NONE`);
  tile terrain stays `CANYON`. The bridge makes the tile standable/crossable.
- **Lava** destroys the bridge when the lava front reaches its row (generic building removal,
  no special case).
- No save-version bump — bridges are buildings (already serialized); the new optional
  `bridgeOrientation` field rides along silently on old saves.

### Market building (v0.90.0, save v14)

- Added neutral **Market** building generated at map-gen on free PLAINS tiles in the middle zones
  (first `EXCLUDED_ZONES_HEAD` and last `EXCLUDED_ZONES_TAIL` zones excluded; eligible middle
  zones default to {4,5,6,7} for a 10-zone map). Count per game configurable via
  `MARKET.MIN_PER_GAME` / `MAX_PER_GAME` (default 1/1); max 1 per eligible zone.
- **Trade action**: player units (all except `SUMMONED`) standing on a Market may Trade once per
  turn, gated like Capture — unit must not have moved this turn. Opening or closing the panel
  without buying never exhausts the unit; only a completed purchase sets `hasTradedThisTurn`.
- **Resource slots** (default 3): each is a one-shot give→gain resource swap (iron/wood/crystal).
  Distinct offers drawn from `MARKET.RESOURCE_OFFER_POOL` when the pool allows. Empty slots
  auto-refill every `AUTO_REFILL_INTERVAL` player turns (free, empties only).
- **Specialist slot** (default 1): one-shot offer drawn from the global pool excluding owned
  specialists; `null` when pool exhausted. Purchase uses a dedicated hire/swap flow — hire when
  storage has room, else an in-panel swap sub-view (no "send away"). Cost: flat
  `SPECIALIST_PRICE_CRYSTAL` crystals (default 3), charged only on completion.
- **Restock**: player-paid action (`RESTOCK_COST`, default 1 crystal) that rerolls all slots
  (including full ones), repeatable, does not count as a trade.
- **Lava-only destruction**: Market is removed permanently when overrun by lava; standard
  building-removal path handles it (no ruin, no rebuild). Enemy AI never targets the Market.
- **Seeded RNG**: offer rolling uses injectable `setMarketRandomSource` (mirrors `waveThemeSystem`).
- Save migration **v13 → v14**: adds `hasTradedThisTurn: false` to all existing units.

### P7 — Ember unlock lookahead (`gameConfig.ts`, `waveThemeSystem.ts`, `waveThemeSystem.test.ts`)

- Added `ENEMY_WAVE_THEME.UNLOCK_LOOKAHEAD` (default `1`) to permit theme composition to include
  enemy types up to one ember tier above current ember.
- Widened theme eligibility and read-player counter eligibility to include lookahead-eligible unit
  types while preserving dynamic ember gating at spawn/launder time.
- Ensured random/read-player theme generation always includes at least one currently unlocked
  (spawnable) unit type by replacing the highest-unlock pick when needed.
- Added shared unlocked-entry filtering for spawn selection and fogged-unit laundering so locked
  lookahead entries are never chosen until ember reaches their unlock requirement.
- Extended wave-theme tests to cover lookahead bounds, guaranteed unlocked entries at roll time,
  and locked-entry behavior before/after ember increases.

### P6 — Tests + version (`waveThemeSystem.test.ts`, `package.json`)

- Replaced obsolete argmax-style wave assertions with deterministic (seeded RNG) wave-theme
  tests in `src/__tests__/waveThemeSystem.test.ts`.
- Added coverage for:
  - Theme type-count bounds, per-type percent bounds, and exact 100% sum.
  - Exclusion of `EMBERLING` / `CAVE_MONSTER` from generated themes and laundering outcomes.
  - Ember unlock gating (`enemyUnlockEmber > ember` cannot be selected).
  - `RIFT_LORD` constraints (`maxThemePercent` share and `maxAlivePerZone` spawn cap behavior).
  - Consecutive-signature anti-repeat behavior (allowing repeats only in forced read-player cases),
    plus read-player total count staying within configured min/max over a simulated game.
  - Laundering scope: only fogged (`!isRevealed`) enemy units are converted.
- Bumped package version from `0.88.9` to `0.89.0`.

### P4 — Recruitment (`enemySystem.ts`)

- `spawnEnemyUnits` now selects the unit type to spawn via `pickUnitFromTheme(state, building)`
  instead of the previous `scoreRecruitmentForBuilding` argmax (`scored[0]`).
  LAVALAIR and INFERNALSANCTUM both route through the active wave theme.
- `AI_RECRUITMENT.BASE_SCORE_GRUNT`, `BASE_SCORE_ARCHER`, `BASE_SCORE_RIDER`, and
  `BASE_SCORE_SIEGE` are now **dead for selection** in the spawn path (they remain in
  `gameConfig.ts` and are still used by `scoreRecruitmentForBuilding` /
  `computeRecruitmentScores` for dev/debug inspection only).
- EMBERNEST / EMBERLING spawn path in `corruptionSystem.ts` is unchanged.
- `SPAWNER_TYPES` constant (`:173`) is unchanged.
