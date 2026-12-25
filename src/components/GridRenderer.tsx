/**
 * GridRenderer – renders the Volcanae 20×105 game grid with camera pan/drag,
 * sprite-based tile/unit/building rendering, HP bars, zoom, and click interaction.
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useGameStore } from '../gameStore';
import { useFloaterStore } from '../floaterStore';
import type { TextRef } from '../i18n/i18n';
import { useText } from '../i18n/useText';
import { useAnimationStore } from '../animationStore';
import { useCombatAnimationStore } from '../combatAnimationStore';
import type { Projectile, SlideKillGhost, CleaveVfx, TileVfx, LineVfx } from '../combatAnimationStore';
import { useShockwaveStore } from '../shockwaveStore';
import { canCapture } from '../captureSystem';
import { getConstructionOptionsForTile } from '../constructionSystem';
import { MAP, MAGE, UNIT_DEFINITIONS, BUILDING_DEFINITIONS, TAG_INFO, RESOURCES } from '../gameConfig';
import { getStrongholdEffectiveCap } from '../techSystem';
import {
  computeRecruitmentBuildingUsage,
  canBuildingEverRecruit,
  getEffectiveHousingPopulationCap,
  isLumberMillWoodcutterPairEligible,
} from '../resourceSystem';
import { ANIMATION } from '../../config/animation';
import { UI } from '../../config/ui';
import { MAGIC_PATH_COLORS, RENDER } from '../../config/render';
import { INPUT } from '../../config/input';
import { TERRAIN_RENDER } from '../../config/terrain';
import { getUnitTargetLevel, usesNonXpProgression } from '../levelSystem';
import { useZoomStore } from '../zoomStore';
import { isReducedMotion, useGraphicsOptionsStore } from '../graphicsOptionsStore';
import { useTerrainRenderMode } from '../terrain/terrainRenderStore';
import { useTerrainTransitionStore } from '../terrain/terrainTransitionStore';
import { isFogFree } from '../terrain/fogLift';
import { getTerrainLook } from '../terrain/terrainLook';
import { useStatusSprite } from '../statusSpriteVariants';
import TerrainCanvas from './TerrainCanvas';
import { UNIT_SPRITE, TILE_SPRITE, TILE_STATUS_SPRITE, TERRAIN_RESOURCE_SPRITE, CRYSTAL_KHYRON_ACTIVE_SPRITE, ENEMY_UNIT_SPRITE, PLAYER_UNIT_SPRITE, TUNNEL_HOLE_SPRITE, TUNNEL_EARTHQUAKE_SPRITE, PORTAL_ENTRANCE_SPRITE, PORTAL_EXIT_SPRITE, MAGE_PORTAL_SPRITE, getBuildingSpritePath, getFactionUnitSpritePath } from '../assetRegistry';
import { isKhyronResonanceActive } from '../khyronSystem';
import { hasUnitDebuffMarker } from '../tagPillState';
import { isCorruptionBoundDrainActive } from '../corruptedQorkSystem';
import { getSuppressedTagsForUnit } from '../tileStatusSystem';
import MissingSprite from './MissingSprite';
import {
  Faction,
  UnitType,
  UnitTag,
  BuildingType,
  TileType,
  TileStatus,
  GridLineMode,
  type Tile,
  type Unit,
  type Building,
} from '../types';
import { edgeCircleDistance, isTileWithinEdgeCircleRange } from '../rangeUtils';
import { createResonanceLightningPaths, getResonanceOverviewZoom } from '../resonanceVfx';
import { createSoulWispPaths } from '../soulWispVfx';
import { nextTileCycleTarget, tileSelectionState } from '../tileCycleHelper';
import { attachCameraContainer, setCameraTarget } from '../cameraRig';
import { clampCameraOffset, shouldRecenterCamera } from '../cameraBounds';
import type { CameraRecenterKey } from '../cameraBounds';
import { canUnitMove, getMovableTiles, canUnitAttack, getAttackTargets, getAttackableUnitTargets, getTauntRestrictedAttackTargets, getTauntBlockedAttackTargetKeys, explainInvalidAttackTarget, canUnitConstruct, canUnitCapture, getHealTargets, getBridgeBuildTargets, explainInvalidHealTarget, explainInvalidBridgeTarget, canUnitSetTrap, getTrapPlacementTargets, explainInvalidTrapTarget, isUnitDisplayExhausted, canUnitCast } from '../unitActions';
import { getValidSpellTargets, explainInvalidSpellTarget, getTransposeTerrainBlockedTargets, getLeashedUnitsForMage, getMageCastBudget, getAmplifiedUnitForMage, getLeashAnchorSelection, isLeashAnchored } from '../spellSystem';
import { getLeashPathSegments } from '../leashPresentation';
import { explainBlockedMagePortalEntry } from '../portalSystem';
import { getMagePath, isMageUnit } from '../unitTraits';
import { resolveUnitBackgroundEffect, useProtectiveLayerFx } from '../unitPresentation';
import { getGravestoneDefensePenalty, isBerserkActive } from '../combatSystem';
import { getGraveZoneMap } from '../graveZoneSystem';
import type { GraveZoneCell } from '../types';
import './GridRenderer.css';

// ============================================================================
// HELPERS
// ============================================================================

function useTileSize(): number {
  const [baseSize, setBaseSize] = useState(() =>
    typeof window !== 'undefined' && window.innerWidth <= RENDER.MOBILE_BREAKPOINT
      ? RENDER.TILE_SIZE_MOBILE
      : RENDER.TILE_SIZE_DESKTOP,
  );

  useEffect(() => {
    const onResize = () => {
      setBaseSize(
        window.innerWidth <= RENDER.MOBILE_BREAKPOINT
          ? RENDER.TILE_SIZE_MOBILE
          : RENDER.TILE_SIZE_DESKTOP,
      );
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Zoom is applied via CSS transform scale on the grid container rather than
  // changing tile sizes, so tileSize stays at the base (unzoomed) value.
  return baseSize;
}

function posKey(x: number, y: number): string {
  return `${x},${y}`;
}

function getGridLineStyle(gridLines: GridLineMode, zoom: number, terrainShader: boolean): React.CSSProperties {
  const alpha = gridLines === GridLineMode.OFF ? 0 : TERRAIN_RENDER.GRID_ALPHA_DOM[gridLines];
  return {
    '--grid-line-width': terrainShader || gridLines === GridLineMode.OFF
      ? '0px'
      : `${TERRAIN_RENDER.GRID_LINE_SCREEN_PX / zoom}px`,
    '--grid-line-color': `rgba(0, 0, 0, ${alpha})`,
  } as React.CSSProperties;
}

const MAGIC_PATH_CSS_VARS = Object.fromEntries(
  Object.entries(MAGIC_PATH_COLORS).flatMap(([path, colors]) =>
    Object.entries(colors).map(([shade, value]) => [`--path-${path.toLowerCase()}-${shade}`, value]),
  ),
) as React.CSSProperties;

/** Returns set of "x,y" keys for tiles that are attackable by the selected player unit.
 *  Includes tiles with enemy units and tiles with enemy buildings (no unit on the tile). */
/** Returns set of "x,y" keys for tiles an enemy unit or enemy building occupies that are
 *  within attack range of a player-owned attacking building (e.g. watchtower). */
function getBuildingAttackableTileKeys(
  building: Building,
  units: Record<string, Unit>,
  buildings: Record<string, Building>,
): Set<string> {
  const keys = new Set<string>();
  if (!building.combatStats || building.faction !== Faction.PLAYER || building.hasAttackedThisTurn) return keys;

  // Enemy units in range
  for (const other of Object.values(units)) {
    if (other.faction === Faction.ENEMY) {
      const inRange = isTileWithinEdgeCircleRange(
        building.position.x, building.position.y,
        other.position.x, other.position.y,
        building.combatStats.attackRange,
      );
      if (inRange) {
        keys.add(posKey(other.position.x, other.position.y));
      }
    }
  }

  // Enemy buildings in range (skip tiles that already have an enemy unit — unit takes priority)
  for (const other of Object.values(buildings)) {
    if (other.faction === Faction.ENEMY && other.combatStats !== null && other.id !== building.id) {
      const key = posKey(other.position.x, other.position.y);
      if (keys.has(key)) continue; // unit on this tile already takes priority
      const inRange = isTileWithinEdgeCircleRange(
        building.position.x, building.position.y,
        other.position.x, other.position.y,
        building.combatStats.attackRange,
      );
      if (inRange) {
        keys.add(key);
      }
    }
  }

  return keys;
}

// ============================================================================
// COMPONENT
// ============================================================================

export default function GridRenderer() {
  const { t } = useText();
  const gridLines = useGraphicsOptionsStore((state) => state.gridLines);
  const terrainMode = useTerrainRenderMode();
  // ── Store selectors ──
  const grid = useGameStore((s) => s.grid);
  const units = useGameStore((s) => s.units);
  const buildings = useGameStore((s) => s.buildings);
  const deathGhosts = useCombatAnimationStore((s) => s.slideKillGhosts);
  const selectedUnitId = useGameStore((s) => s.selectedUnitId);
  const selectedBuildingId = useGameStore((s) => s.selectedBuildingId);
  const selectedTilePos = useGameStore((s) => s.selectedTilePos);
  const turn = useGameStore((s) => s.turn);
  const isAnimating = useAnimationStore((s) => s.isAnimating);
  const cameraTargetRevision = useAnimationStore((s) => s.cameraTargetRevision);
  const [tauntGuidanceVisible, setTauntGuidanceVisible] = useState(false);
  const [tauntGuidanceEpoch, setTauntGuidanceEpoch] = useState(0);
  const tauntGuidanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const selectUnit = useGameStore((s) => s.selectUnit);
  const selectBuilding = useGameStore((s) => s.selectBuilding);
  const clearSelection = useGameStore((s) => s.clearSelection);
  const selectTile = useGameStore((s) => s.selectTile);
  const moveUnit = useGameStore((s) => s.moveUnit);
  const attackUnit = useGameStore((s) => s.attackUnit);
  const attackBuilding = useGameStore((s) => s.attackBuilding);
  const buildingAttackUnit = useGameStore((s) => s.buildingAttackUnit);
  const buildingAttackBuilding = useGameStore((s) => s.buildingAttackBuilding);
  const healUnit = useGameStore((s) => s.healUnit);
  const pendingHealerId = useGameStore((s) => s.pendingHealerId);
  const cancelHealMode = useGameStore((s) => s.cancelHealMode);
  const pendingSpellCast = useGameStore((s) => s.pendingSpellCast);
  const spellCasterPath = pendingSpellCast ? getMagePath(units[pendingSpellCast.mageId]) : null;
  const pendingTransposeFirstUnitId = useGameStore((s) => s.pendingTransposeFirstUnitId);
  const pendingMagePortalFirstPos = useGameStore((s) => s.pendingMagePortalFirstPos);
  const cancelSpellCast = useGameStore((s) => s.cancelSpellCast);
  const castSpell = useGameStore((s) => s.castSpell);
  const pendingBridgeBuilderId = useGameStore((s) => s.pendingBridgeBuilderId);
  const cancelBridgeBuildMode = useGameStore((s) => s.cancelBridgeBuildMode);
  const buildBridge = useGameStore((s) => s.buildBridge);
  const pendingTrapSetterId = useGameStore((s) => s.pendingTrapSetterId);
  const trapSetterCanSetTrap = useGameStore((s) => {
    const setter = s.pendingTrapSetterId ? s.units[s.pendingTrapSetterId] : undefined;
    return !!setter && canUnitSetTrap(setter, s);
  });
  const cancelTrapSetMode = useGameStore((s) => s.cancelTrapSetMode);
  const placeTrapAt = useGameStore((s) => s.placeTrapAt);
  const strongholdTotalCap = useGameStore((s) => getStrongholdEffectiveCap(s).totalCap);
  const portals = useGameStore((s) => s.portals);
  // Precompute recruitment usage (current/limit) for each player-owned recruitment building type.
  // Uses stable s.units / s.buildings selectors + useMemo so the result object is only
  // recreated when actual unit or building state changes — avoids an infinite re-render loop
  // that would occur if the selector returned a new object reference on every call.
  const _recruitUnits = useGameStore((s) => s.units);
  const _recruitBuildings = useGameStore((s) => s.buildings);
  const _recruitSpecialists = useGameStore((s) => s.specialists);
  const _recruitSpecialistStorage = useGameStore((s) => s.globalSpecialistStorage);
  const recruitmentUsage = useMemo(() => {
    const result: Partial<Record<BuildingType, { current: number; limit: number }>> = {};
    const recruitingTypes = [
      BuildingType.STRONGHOLD,
      BuildingType.BARRACKS,
      BuildingType.ARCHER_CAMP,
      BuildingType.RIDER_CAMP,
      BuildingType.SIEGE_CAMP,
      BuildingType.CRYSTAL_CHAMBER,
    ] as BuildingType[];
    for (const bt of recruitingTypes) {
      if (BUILDING_DEFINITIONS[bt]?.unitLimit !== undefined) {
        result[bt] = computeRecruitmentBuildingUsage(
          { units: _recruitUnits, buildings: _recruitBuildings, specialists: _recruitSpecialists, globalSpecialistStorage: _recruitSpecialistStorage },
          bt,
        );
      }
    }
    return result;
  }, [_recruitUnits, _recruitBuildings, _recruitSpecialists, _recruitSpecialistStorage]);

  // ── Animation store selectors ──
  const cameraTarget = useAnimationStore((s) => s.cameraTarget);
  const cameraMoveDurationMs = useAnimationStore((s) => s.cameraMoveDurationMs);
  const resonanceOverview = useAnimationStore((s) => s.resonanceOverview);

  // ── Zoom store ──
  // Subscribe to zoom for rendering; mutations go through getState() to avoid extra subscriptions.
  const userZoom = useZoomStore((s) => s.zoom);

  const tileSize = useTileSize();
  const borderPx = TERRAIN_RENDER.BORDER_COLS * tileSize;
  const viewportRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const fogCanvasRef = useRef<HTMLCanvasElement>(null);
  const [viewportWidth, setViewportWidth] = useState<number | null>(null);
  const overviewZoom = resonanceOverview && viewportWidth !== null && viewportWidth > 0
    ? getResonanceOverviewZoom(viewportWidth, tileSize, userZoom)
    : null;
  const zoom = overviewZoom ?? userZoom;

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const updateWidth = () => setViewportWidth(viewport.clientWidth);
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  // ── Pinch-to-zoom state ──
  const pinchState = useRef<{
    active: boolean;
    prevDist: number;
    prevMidX: number;
    prevMidY: number;
    pointers: Map<number, { x: number; y: number }>;
  }>({ active: false, prevDist: 0, prevMidX: 0, prevMidY: 0, pointers: new Map() });

  // ── Camera drag state ──
  const dragState = useRef({
    isDragging: false,
    isDragActive: false,
    startX: 0,
    startY: 0,
    scrollLeft: 0,
    scrollTop: 0,
    lastMoveTime: 0,
    lastMoveX: 0,
    lastMoveY: 0,
    velocityX: 0,
    velocityY: 0,
  });
  // Tracks whether the last RMB press resulted in a drag (used by contextmenu handler)
  const rmbWasDragging = useRef(false);
  // rAF handle for touch inertia; cancelled when a new drag starts
  const inertiaRaf = useRef<number | null>(null);

  // Offset the inner container; we store actual scroll position internally
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const instantCameraRef = useRef(false);
  const initialCameraPlacementRef = useRef<'pending' | 'applying' | 'done'>('pending');
  const initialCameraOffsetRef = useRef<{ x: number; y: number } | null>(null);

  // Keep a ref to the latest offset so it can be read synchronously in effects
  const offsetRef = useRef(offset);
  offsetRef.current = offset;

  // Every camera offset change goes through here so the map stays inside the viewport bounds.
  const moveCamera = useCallback((next: { x: number; y: number }, zoomForClamp: number) => {
    const viewportEl = viewportRef.current;
    const containerEl = containerRef.current;
    const nextOffset = viewportEl && containerEl
      ? clampCameraOffset(next, {
          zoom: zoomForClamp,
          viewportW: viewportEl.clientWidth,
          viewportH: viewportEl.clientHeight,
          mapW: containerEl.offsetWidth,
          mapH: containerEl.offsetHeight,
        }, RENDER.CAMERA_OVERSCROLL)
      : next;
    setOffset(nextOffset);
    return nextOffset;
  }, []);

  useLayoutEffect(() => {
    attachCameraContainer(containerRef.current);
    return () => attachCameraContainer(null);
  }, []);

  useLayoutEffect(() => {
    setCameraTarget(
      { x: offset.x, y: offset.y, zoom },
      {
        animate: initialCameraPlacementRef.current === 'done' && !instantCameraRef.current,
        durationMs: cameraMoveDurationMs,
      },
    );
    if (initialCameraPlacementRef.current === 'applying' && offset === initialCameraOffsetRef.current) {
      initialCameraPlacementRef.current = 'done';
    }
  }, [offset, zoom, cameraMoveDurationMs]);

  // Helper: zoom to a new value and adjust offset so the given focal point (in viewport px)
  // stays fixed on screen. Call this for wheel and button zooming.
  const applyZoom = useCallback((newZoom: number, focalX: number, focalY: number) => {
    if (useAnimationStore.getState().resonanceOverview) return;
    const clampedZoom = Math.min(RENDER.ZOOM_MAX, Math.max(RENDER.ZOOM_MIN, newZoom));
    const oldZoom = useZoomStore.getState().zoom;
    const ratio = clampedZoom / oldZoom;
    const { x: ox, y: oy } = offsetRef.current;
    moveCamera({ x: focalX - (focalX - ox) * ratio, y: focalY - (focalY - oy) * ratio }, clampedZoom);
    useZoomStore.getState().setZoom(clampedZoom);
  }, [moveCamera]);

  // ── Mouse wheel zoom (zooms around cursor position) ──
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const handler = (e: WheelEvent) => {
      e.preventDefault();
      const rect = vp.getBoundingClientRect();
      const oldZoom = useZoomStore.getState().zoom;
      const delta = e.deltaY < 0 ? +RENDER.ZOOM_STEP : -RENDER.ZOOM_STEP;
      applyZoom(oldZoom + delta, e.clientX - rect.left, e.clientY - rect.top);
    };
    vp.addEventListener('wheel', handler, { passive: false });
    return () => vp.removeEventListener('wheel', handler);
  }, [applyZoom]);

  // Zoom buttons: step zoom around the viewport centre.
  const handleZoomButton = useCallback((delta: number) => {
    const vp = viewportRef.current;
    if (vp) applyZoom(useZoomStore.getState().zoom + delta, vp.clientWidth / 2, vp.clientHeight / 2);
  }, [applyZoom]);

  // Saves the camera position just before animations begin so it can be restored afterwards
  const preAnimationOffsetRef = useRef<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    if (isAnimating) {
      // Animation starting — capture the current camera position
      preAnimationOffsetRef.current = offsetRef.current;
    } else {
      // Animation ended — restore the camera to where it was before
      if (preAnimationOffsetRef.current) {
        // The overview ends in the same commit, so clamp against the manual zoom.
        moveCamera(preAnimationOffsetRef.current, useZoomStore.getState().zoom);
        preAnimationOffsetRef.current = null;
      }
    }
  }, [isAnimating, moveCamera]);

  // When camera target changes, update offset to center viewport on target.
  // Manual zoom keeps its focal point; only the temporary overview re-centres.
  // Runs after the restore effect so a queue end is not overridden by the last target.
  const lastCameraTargetRef = useRef<CameraRecenterKey | null>(null);
  useLayoutEffect(() => {
    const viewportEl = viewportRef.current;
    if (!viewportEl) return;
    const nextKey = { target: cameraTarget, tileSize, requestRevision: cameraTargetRevision };
    const previousKey = lastCameraTargetRef.current;
    lastCameraTargetRef.current = nextKey;
    if (!shouldRecenterCamera(previousKey, nextKey, useAnimationStore.getState().isAnimating)) return;
    const viewportW = viewportEl.clientWidth;
    const viewportH = viewportEl.clientHeight;
    const currentZoom = overviewZoom ?? useZoomStore.getState().zoom;
    const isInitialPlacement = initialCameraPlacementRef.current === 'pending';
    if (isInitialPlacement) initialCameraPlacementRef.current = 'applying';
    const nextOffset = moveCamera({
      x: viewportW / 2 - (borderPx + (overviewZoom !== null
        ? MAP.GRID_WIDTH * tileSize / 2
        : cameraTarget.x * tileSize + tileSize / 2)) * currentZoom,
      y: viewportH / 2 - (cameraTarget.y * tileSize + tileSize / 2) * currentZoom,
    }, currentZoom);
    if (isInitialPlacement) initialCameraOffsetRef.current = nextOffset;
  }, [cameraTarget, cameraTargetRevision, tileSize, borderPx, overviewZoom, moveCamera]);

  // ── Pan / Drag handlers ──
  // On desktop: drag is activated only while RMB is held.
  // On touch / pen: drag is activated by primary pointer (finger).
  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (isAnimating) return; // Lock drag during animation

      const isTouch = e.pointerType === 'touch';
      const isRMB = e.button === 2;

      // ── Pinch tracking ──
      if (isTouch) {
        const ps = pinchState.current;
        ps.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (ps.pointers.size === 2) {
          const pts = Array.from(ps.pointers.values());
          const startDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
          ps.prevDist = startDist;
          ps.prevMidX = (pts[0].x + pts[1].x) / 2;
          ps.prevMidY = (pts[0].y + pts[1].y) / 2;
          ps.active = true;
          // Capture both pointers so move events aren't lost if fingers move off the element.
          // We use e.currentTarget (the viewport div) as the capture target so both pointers
          // route to the same element regardless of which child was under each finger.
          const vpEl = e.currentTarget as HTMLElement;
          for (const [pid] of ps.pointers) {
            vpEl.setPointerCapture?.(pid);
          }
          // Cancel any active pan drag — we're switching to pinch
          dragState.current.isDragActive = false;
          dragState.current.isDragging = true;
          // Keep the camera rig's gesture updates instant during pinch.
          instantCameraRef.current = true;
          // Cancel any ongoing inertia
          if (inertiaRaf.current !== null) {
            cancelAnimationFrame(inertiaRaf.current);
            inertiaRaf.current = null;
          }
          return; // don't start a drag during pinch
        }
      }

      // Reset isDragging on any pointer-down so a post-drag LMB click isn't blocked
      dragState.current.isDragging = false;

      const shouldDrag = isRMB || (isTouch && e.isPrimary);
      if (!shouldDrag) return;

      // Cancel any ongoing inertia scroll before starting a new drag
      if (inertiaRaf.current !== null) {
        cancelAnimationFrame(inertiaRaf.current);
        inertiaRaf.current = null;
      }

      // Keep the camera rig's gesture updates instant while panning manually.
      instantCameraRef.current = true;

      dragState.current = {
        isDragging: false,
        isDragActive: true,
        startX: e.clientX,
        startY: e.clientY,
        scrollLeft: offset.x,
        scrollTop: offset.y,
        lastMoveTime: performance.now(),
        lastMoveX: e.clientX,
        lastMoveY: e.clientY,
        velocityX: 0,
        velocityY: 0,
      };
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    },
    [offset, isAnimating],
  );

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    // ── Pinch-to-zoom ──
    if (e.pointerType === 'touch') {
      const ps = pinchState.current;
      if (ps.pointers.has(e.pointerId)) {
        ps.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }
      if (ps.active && ps.pointers.size === 2) {
        const pts = Array.from(ps.pointers.values());
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        const mx = (pts[0].x + pts[1].x) / 2;
        const my = (pts[0].y + pts[1].y) / 2;

        if (ps.prevDist > 0) {
          // Incremental zoom: scale relative to the previous frame so the
          // pinch midpoint stays fixed under both fingers.
          const oldZoom = useZoomStore.getState().zoom;
          const newZoom = Math.min(RENDER.ZOOM_MAX, Math.max(RENDER.ZOOM_MIN, oldZoom * (dist / ps.prevDist)));
          const ratio = newZoom / oldZoom;

          // Adjust offset so the element under prevMid stays under curMid after scaling.
          // Formula: newOffset = curMid - (prevMid - oldOffset) * (newZoom / oldZoom)
          const { x: ox, y: oy } = offsetRef.current;
          const newOx = mx - (ps.prevMidX - ox) * ratio;
          const newOy = my - (ps.prevMidY - oy) * ratio;

          useZoomStore.getState().setZoom(newZoom);
          moveCamera({ x: newOx, y: newOy }, newZoom);
        }

        ps.prevDist = dist;
        ps.prevMidX = mx;
        ps.prevMidY = my;
        return; // don't pan while pinching
      }
    }

    const ds = dragState.current;
    if (!ds.isDragActive) return;
    const dx = e.clientX - ds.startX;
    const dy = e.clientY - ds.startY;
    const exceedsDragThreshold = e.pointerType === 'touch'
      ? Math.hypot(dx, dy) > INPUT.TOUCH_DRAG_THRESHOLD_PX
      : Math.abs(dx) + Math.abs(dy) > 4;
    if (!ds.isDragging && exceedsDragThreshold) {
      ds.isDragging = true;
      // Cancel the long-press-deselect timer the moment dragging/scrolling begins
      // so that a touch scroll lasting > 500 ms does not clear the selection and
      // hide the spell-cancel UI.
      if (longPressTimer.current) {
        clearTimeout(longPressTimer.current);
        longPressTimer.current = null;
      }
    }
    if (ds.isDragging) {
      moveCamera({ x: ds.scrollLeft + dx, y: ds.scrollTop + dy }, useZoomStore.getState().zoom);

      // Sample velocity for touch inertia using exponential moving average
      // so the lift-off velocity reflects the recent motion, not just the
      // last (potentially tiny) event delta.
      if (e.pointerType === 'touch') {
        const now = performance.now();
        const dt = now - ds.lastMoveTime;
        if (dt > 0) {
          const instantVx = (e.clientX - ds.lastMoveX) / dt;
          const instantVy = (e.clientY - ds.lastMoveY) / dt;
          // alpha grows with dt so a long gap fully replaces the stored value
          const alpha = Math.min(1, dt / 50);
          ds.velocityX = alpha * instantVx + (1 - alpha) * ds.velocityX;
          ds.velocityY = alpha * instantVy + (1 - alpha) * ds.velocityY;
        }
        ds.lastMoveTime = now;
        ds.lastMoveX = e.clientX;
        ds.lastMoveY = e.clientY;
      }
    }
  }, [moveCamera]);

  const onPointerUp = useCallback((e: React.PointerEvent) => {
    // ── Pinch cleanup ──
    if (e.pointerType === 'touch') {
      const ps = pinchState.current;
      ps.pointers.delete(e.pointerId);
      if (ps.active) {
        ps.active = false;
        instantCameraRef.current = false;
        return;
      }
    }

    const ds = dragState.current;
    if (!ds.isDragActive) return;
    // Capture drag state before clearing, so the contextmenu handler can read it
    if (e.pointerType === 'mouse' && e.button === 2) {
      rmbWasDragging.current = ds.isDragging;
    }
    ds.isDragActive = false;
    // isDragging intentionally not reset here – onClick checks it to skip post-drag clicks

    // Start inertia scroll for touch swipes
    if (e.pointerType === 'touch' && ds.isDragging) {
      // Keep camera updates instant during inertia and resume tweening afterward.
      let vx = ds.velocityX;
      let vy = ds.velocityY;
      let lastTime = performance.now();

      const inertiaFrame = (now: number) => {
        const dt = Math.min(now - lastTime, 32); // cap to avoid large jumps on tab-switch
        lastTime = now;

        const dx = vx * dt;
        const dy = vy * dt;

        const current = offsetRef.current;
        moveCamera({ x: current.x + dx, y: current.y + dy }, useZoomStore.getState().zoom);

        // Time-based decay: consistent deceleration regardless of frame rate
        const decayFactor = Math.pow(INPUT.SWIPE_FRICTION, dt / 16.67);
        vx *= decayFactor;
        vy *= decayFactor;

        if (Math.abs(vx) > INPUT.SWIPE_MIN_VELOCITY || Math.abs(vy) > INPUT.SWIPE_MIN_VELOCITY) {
          inertiaRaf.current = requestAnimationFrame(inertiaFrame);
        } else {
          inertiaRaf.current = null;
          instantCameraRef.current = false;
        }
      };

      inertiaRaf.current = requestAnimationFrame(inertiaFrame);
    } else {
      // Non-touch drag (RMB) or touch tap without drag ends instant camera updates.
      instantCameraRef.current = false;
    }
  }, [moveCamera]);

  // ── Reachable / Attackable sets ──
  const selectedUnit = selectedUnitId ? units[selectedUnitId] : undefined;
  const selectedBuilding = selectedBuildingId ? buildings[selectedBuildingId] : undefined;

  useEffect(() => {
    setTauntGuidanceVisible(false);
    if (tauntGuidanceTimer.current !== null) clearTimeout(tauntGuidanceTimer.current);
    tauntGuidanceTimer.current = null;
    return () => {
      if (tauntGuidanceTimer.current !== null) clearTimeout(tauntGuidanceTimer.current);
    };
  }, [selectedUnitId, turn, isAnimating]);

  const reachableSet = useMemo<Set<string>>(() => {
    if (pendingSpellCast || pendingTrapSetterId || !selectedUnit || selectedUnit.faction !== Faction.PLAYER) return new Set();
    return getMovableTiles(selectedUnit, useGameStore.getState());
  }, [selectedUnit, pendingTrapSetterId, pendingSpellCast]);

  const attackableSet = useMemo<Set<string>>(() => {
    if (pendingSpellCast) return new Set();
    // Unit attack range (enemy units and enemy buildings)
    if (selectedUnit && selectedUnit.faction === Faction.PLAYER) {
      return getAttackTargets(selectedUnit, units, buildings, grid, useGameStore.getState());
    }
    // Building attack range (e.g. player watchtower)
    if (selectedBuilding && selectedBuilding.combatStats && selectedBuilding.faction === Faction.PLAYER) {
      return getBuildingAttackableTileKeys(selectedBuilding, units, buildings);
    }
    return new Set();
  }, [selectedUnit, selectedBuilding, units, buildings, grid, pendingSpellCast]);

  const tauntBlockedAttackSet = useMemo<Set<string>>(() => {
    if (pendingSpellCast || !selectedUnit || selectedUnit.faction !== Faction.PLAYER) return new Set();
    return getTauntBlockedAttackTargetKeys(selectedUnit, units, grid, useGameStore.getState());
  }, [selectedUnit, units, grid, pendingSpellCast]);

  const tauntGuidanceTargetSet = useMemo<Set<string>>(() => {
    if (!tauntGuidanceVisible || pendingSpellCast || !selectedUnit || selectedUnit.faction !== Faction.PLAYER) {
      return new Set();
    }
    const legalTargets = getAttackableUnitTargets(selectedUnit, units, grid, useGameStore.getState());
    return new Set(
      getTauntRestrictedAttackTargets(legalTargets)
        .filter((target) => target.tags.includes(UnitTag.TAUNT))
        .map((target) => posKey(target.position.x, target.position.y)),
    );
  }, [tauntGuidanceVisible, selectedUnit, units, grid, pendingSpellCast]);

  // Heal target highlighting: when a healer is in heal-mode, show healable tiles
  const healableSet = useMemo<Set<string>>(() => {
    if (!pendingHealerId) return new Set();
    const targets = getHealTargets(useGameStore.getState(), pendingHealerId);
    const set = new Set<string>();
    for (const tid of targets) {
      const u = units[tid];
      if (u) set.add(posKey(u.position.x, u.position.y));
    }
    return set;
  }, [pendingHealerId, units]);

  // Bridge-build target highlighting: when a bridge builder is in bridge-build mode
  const bridgeBuildTargetSet = useMemo<Set<string>>(() => {
    if (!pendingBridgeBuilderId) return new Set();
    const state = useGameStore.getState();
    const builderUnit = state.units[pendingBridgeBuilderId];
    if (!builderUnit) return new Set();
    const targets = getBridgeBuildTargets(builderUnit, state);
    const set = new Set<string>();
    for (const t of targets) {
      set.add(posKey(t.pos.x, t.pos.y));
    }
    return set;
  }, [pendingBridgeBuilderId, units]);

  // Trap placement target highlighting: when a trap setter is in trap-set mode
  const trapPlacementTargetSet = useMemo<Set<string>>(() => {
    if (!pendingTrapSetterId || !trapSetterCanSetTrap) return new Set();
    const setterUnit = units[pendingTrapSetterId];
    if (!setterUnit) return new Set();
    const targets = getTrapPlacementTargets(setterUnit, { ...useGameStore.getState(), grid });
    const set = new Set<string>();
    for (const t of targets) {
      set.add(posKey(t.x, t.y));
    }
    return set;
  }, [pendingTrapSetterId, trapSetterCanSetTrap, units, grid]);

  // Spell target highlighting: when a spell cast is pending, show valid target tiles
  const spellTargetSet = useMemo<Set<string>>(() => {
    if (!pendingSpellCast) return new Set();
    const targets = getValidSpellTargets(
      useGameStore.getState(),
      pendingSpellCast.mageId,
      pendingSpellCast.spellId,
    );
    const set = new Set<string>();
    for (const p of targets) set.add(posKey(p.x, p.y));
    return set;
  }, [pendingSpellCast, pendingTransposeFirstUnitId, units, buildings, grid]);

  // Transpose second pick: same-faction in-range units whose swap fails only
  // the destination-terrain check get a blocked marker before clicking.
  const spellBlockedSet = useMemo<Set<string>>(() => {
    if (!pendingSpellCast || pendingSpellCast.spellId !== 'TRANSPOSE' || !pendingTransposeFirstUnitId) {
      return new Set();
    }
    const targets = getTransposeTerrainBlockedTargets(useGameStore.getState(), pendingSpellCast.mageId);
    const set = new Set<string>();
    for (const p of targets) set.add(posKey(p.x, p.y));
    return set;
  }, [pendingSpellCast, pendingTransposeFirstUnitId, units, buildings, grid]);

  // Leash visual: when a Mage (with leashed demons) or an Ember Demon is selected,
  // highlight both the demon tile and the mage tile.
  const leashSet = useMemo<Set<string>>(() => {
    const set = new Set<string>();
    if (!selectedUnit) return set;
    if (isMageUnit(selectedUnit)) {
      for (const leashedUnit of getLeashedUnitsForMage(units, selectedUnit.id)) {
        set.add(posKey(leashedUnit.position.x, leashedUnit.position.y));
          set.add(posKey(selectedUnit.position.x, selectedUnit.position.y));
      }
    } else if (selectedUnit.tags.includes(UnitTag.LEASHED) && selectedUnit.controllerMageId) {
      const mage = units[selectedUnit.controllerMageId];
      if (mage) {
        set.add(posKey(selectedUnit.position.x, selectedUnit.position.y));
        set.add(posKey(mage.position.x, mage.position.y));
      }
    }
    return set;
  }, [selectedUnit, units]);

  // Leash-warn set: tiles at risk because a leashed unit is out of Mage range.
  const leashWarnSet = useMemo<Set<string>>(() => {
    const set = new Set<string>();
    if (!selectedUnit) return set;
    let mage: typeof selectedUnit | undefined;
    let leashedUnits: Unit[] = [];
    if (isMageUnit(selectedUnit)) {
      mage = selectedUnit;
      leashedUnits = getLeashedUnitsForMage(units, selectedUnit.id);
    } else if (selectedUnit.tags.includes(UnitTag.LEASHED) && selectedUnit.controllerMageId) {
      mage = units[selectedUnit.controllerMageId];
      leashedUnits = [selectedUnit];
    }
    if (!mage) return set;
    for (const leashedUnit of leashedUnits) {
      if (!isLeashAnchored(useGameStore.getState(), leashedUnit)) {
        set.add(posKey(leashedUnit.position.x, leashedUnit.position.y));
        set.add(posKey(mage.position.x, mage.position.y));
      }
    }
    return set;
  }, [selectedUnit, units]);

  // Slide preview: for each FROZEN destination in the reachable set, compute
  // where the unit would slide to and highlight that secondary destination.
  // Direction is sign(frozenTile - unit), which is identical to what moveUnit
  // computes as moveDx/moveDy — so the preview always matches the actual slide.
  const slidePreviewSet = useMemo<Set<string>>(() => {
    const set = new Set<string>();
    if (!selectedUnit || selectedUnit.faction !== Faction.PLAYER) return set;
    if (selectedUnit.tags.includes(UnitTag.FLYING)) return set;
    for (const key of reachableSet) {
      const [kx, ky] = key.split(',').map(Number);
      const tile = grid[ky]?.[kx];
      if (!tile || tile.status !== TileStatus.FROZEN) continue;
      // Implied slide direction: from unit position toward this frozen destination
      const dx = Math.sign(kx - selectedUnit.position.x);
      const dy = Math.sign(ky - selectedUnit.position.y);
      if (dx === 0 && dy === 0) continue; // same tile (shouldn't happen)
      const slideX = kx + dx;
      const slideY = ky + dy;
      if (slideX < 0 || slideX >= MAP.GRID_WIDTH || slideY < 0 || slideY >= MAP.GRID_HEIGHT) continue;
      const slideDest = grid[slideY]?.[slideX];
      if (!slideDest) continue;
      // Mirror the resolveSlide blocking conditions so the preview matches actual behaviour.
      // A unit on the slide destination means the slide would be blocked — skip.
      if (slideDest.unitId !== null) continue;
      // A combat building (combatStats !== null, except neutral Watchtower) blocks the slide.
      if (slideDest.buildingId !== null) {
        const bld = buildings[slideDest.buildingId];
        if (bld && bld.combatStats !== null) {
          const isNeutralWatchtower = bld.type === BuildingType.WATCHTOWER && bld.faction === null;
          if (!isNeutralWatchtower) continue;
        }
      }
      set.add(`${slideX},${slideY}`);
    }
    return set;
  }, [selectedUnit, reachableSet, grid, buildings]);

  // ── Tunnel visualization sets ──
  const tunnelHoleSet = useMemo<Set<string>>(() => {
    const set = new Set<string>();
    for (const unit of Object.values(units)) {
      if (!unit.tunnelStartPosition) continue;
      if (unit.tunnelState === 'DIGGING_IN' || unit.tunnelState === 'UNDERGROUND') {
        set.add(`${unit.tunnelStartPosition.x},${unit.tunnelStartPosition.y}`);
      }
    }
    return set;
  }, [units]);

  const earthquakeSet = useMemo<Set<string>>(() => {
    const set = new Set<string>();
    for (const unit of Object.values(units)) {
      if (!unit.tunnelPlannedEmergence) continue;
      if (unit.tunnelState === 'EMERGING') {
        set.add(`${unit.tunnelPlannedEmergence.x},${unit.tunnelPlannedEmergence.y}`);
      }
    }
    return set;
  }, [units]);

  // ── Portal visualization sets ──
  const portalEntranceSet = useMemo<Set<string>>(() => {
    const set = new Set<string>();
    for (const portal of Object.values(portals)) {
      set.add(`${portal.entrancePos.x},${portal.entrancePos.y}`);
      if (portal.kind === 'MAGE') set.add(`${portal.exitPos.x},${portal.exitPos.y}`);
    }
    return set;
  }, [portals]);

  const magePortalSet = useMemo<Set<string>>(() => {
    const set = new Set<string>();
    for (const portal of Object.values(portals)) {
      if (portal.kind !== 'MAGE') continue;
      set.add(`${portal.entrancePos.x},${portal.entrancePos.y}`);
      set.add(`${portal.exitPos.x},${portal.exitPos.y}`);
    }
    return set;
  }, [portals]);

  const portalExitSet = useMemo<Set<string>>(() => {
    const set = new Set<string>();
    for (const portal of Object.values(portals)) {
      if (portal.kind !== 'MAGE') set.add(`${portal.exitPos.x},${portal.exitPos.y}`);
    }
    return set;
  }, [portals]);
  const pendingPortalFirstSet = useMemo(
    () => new Set(pendingMagePortalFirstPos ? [posKey(pendingMagePortalFirstPos.x, pendingMagePortalFirstPos.y)] : []),
    [pendingMagePortalFirstPos],
  );

  // ── Tile click ──
  const triggerInvalidActionVfx = useCallback((x: number, y: number) => {
    useCombatAnimationStore.getState().addTileVfx({
      id: crypto.randomUUID(),
      x,
      y,
      variant: 'INVALID_ACTION',
      durationMs: ANIMATION.INVALID_ACTION_VFX_MS,
    });
  }, []);

  const showInvalidReasonFloater = useCallback((x: number, y: number, reason: TextRef) => {
    useFloaterStore.getState().addFloater({
      value: 0,
      label: `🚫 ${t(reason)}`,
      x,
      y,
      isEnemy: false,
      floaterType: 'damage',
    });
  }, [t]);

  const handleTileClick = useCallback(
    (x: number, y: number) => {
      if (dragState.current.isDragging) return;
      if (isAnimating) return; // Lock clicks during animation

      const tile = grid[y][x];
      const key = posKey(x, y);

      // Fogged tiles: clear selection and bail — the player cannot see what is there
      if (!tile.isRevealed) {
        clearSelection();
        return;
      }

      // Priority 0 — Heal mode: if waiting for heal target selection
      if (pendingHealerId && healableSet.has(key) && tile.unitId) {
        healUnit(pendingHealerId, tile.unitId);
        return;
      }
      if (pendingHealerId) {
        const reason = explainInvalidHealTarget(useGameStore.getState(), pendingHealerId, { x, y });
        if (reason) {
          showInvalidReasonFloater(x, y, reason);
          return;
        }
        triggerInvalidActionVfx(x, y);
        cancelHealMode();
        return;
      }

      // Priority 0.4 — Bridge build mode: clicking a valid canyon target builds a bridge
      if (pendingBridgeBuilderId && bridgeBuildTargetSet.has(key)) {
        buildBridge(pendingBridgeBuilderId, { x, y });
        cancelBridgeBuildMode();
        return;
      }
      if (pendingBridgeBuilderId) {
        const reason = explainInvalidBridgeTarget(useGameStore.getState(), pendingBridgeBuilderId, { x, y });
        if (reason) {
          showInvalidReasonFloater(x, y, reason);
          return;
        }
        triggerInvalidActionVfx(x, y);
        cancelBridgeBuildMode();
        return;
      }

      // Priority 0.45 — Trap set mode: clicking a valid tile places the trap
      if (pendingTrapSetterId && trapPlacementTargetSet.has(key)) {
        placeTrapAt(x, y);
        return;
      }
      if (pendingTrapSetterId) {
        const reason = explainInvalidTrapTarget(useGameStore.getState(), pendingTrapSetterId, { x, y });
        if (reason) {
          showInvalidReasonFloater(x, y, reason);
          return;
        }
        triggerInvalidActionVfx(x, y);
        cancelTrapSetMode();
        return;
      }

      // Priority 0.5 — Spell cast mode: clicking a valid target casts the spell; anything else cancels
      if (pendingSpellCast && spellTargetSet.has(key)) {
        castSpell({ x, y });
        return;
      }
      if (pendingSpellCast) {
        const reason = explainInvalidSpellTarget(
          useGameStore.getState(),
          pendingSpellCast.mageId,
          pendingSpellCast.spellId,
          { x, y },
        );
        if (reason) {
          showInvalidReasonFloater(x, y, reason);
          return;
        }
        triggerInvalidActionVfx(x, y);
        cancelSpellCast();
        return;
      }

      // Priority 1 — Own player unit on tile
      // Cycle: unit → building (if present) → terrain → unit
      if (tile.unitId) {
        const u = units[tile.unitId];
        if (u && u.faction === Faction.PLAYER) {
          const sel = tileSelectionState(tile.unitId, tile.buildingId, selectedUnitId, selectedBuildingId);
          const target = nextTileCycleTarget(sel, true, !!tile.buildingId, tile.isRevealed && !tile.isLava);
          if (target === 'building') selectBuilding(tile.buildingId!);
          else if (target === 'terrain') selectTile({ x, y });
          else selectUnit(tile.unitId);
          return;
        }
      }

      // Priority 2 — Enemy unit on tile, valid attack available (unit or building attack)
      // Priority 3 — Enemy unit on tile, no valid attack: select for inspection
      // Cycle: unit → building (if present) → terrain → unit
      if (tile.unitId) {
        const u = units[tile.unitId];
        if (u && u.faction === Faction.ENEMY) {
          // Unit attack
          if (
            selectedUnit &&
            canUnitAttack(selectedUnit, useGameStore.getState()) &&
            attackableSet.has(key)
          ) {
            attackUnit(selectedUnit.id, tile.unitId);
            return;
          }
          // Building attack (e.g. player watchtower attacking enemy unit)
          if (
            selectedBuilding &&
            selectedBuilding.combatStats &&
            selectedBuilding.faction === Faction.PLAYER &&
            !selectedBuilding.hasAttackedThisTurn &&
            attackableSet.has(key)
          ) {
            buildingAttackUnit(selectedBuilding.id, tile.unitId);
            return;
          }
          if (selectedUnit && selectedUnit.faction === Faction.PLAYER) {
            const reason = explainInvalidAttackTarget(
              selectedUnit,
              units,
              grid,
              useGameStore.getState(),
              { x, y },
            );
            if (reason) {
              if (reason.key === 'reason.attack.tauntRequired') {
                if (tauntGuidanceTimer.current !== null) clearTimeout(tauntGuidanceTimer.current);
                setTauntGuidanceVisible(true);
                setTauntGuidanceEpoch((epoch) => epoch + 1);
                tauntGuidanceTimer.current = setTimeout(() => {
                  setTauntGuidanceVisible(false);
                  tauntGuidanceTimer.current = null;
                }, ANIMATION.TAUNT_GUIDANCE_MS);
              }
              triggerInvalidActionVfx(x, y);
              showInvalidReasonFloater(x, y, reason);
              return;
            }
          }
          const sel = tileSelectionState(tile.unitId, tile.buildingId, selectedUnitId, selectedBuildingId);
          const target = nextTileCycleTarget(sel, true, !!tile.buildingId, tile.isRevealed && !tile.isLava);
          if (target === 'building') selectBuilding(tile.buildingId!);
          else if (target === 'terrain') selectTile({ x, y });
          else selectUnit(tile.unitId);
          return;
        }
      }

      // Priority 4 — Tile in movement range, unit can still move
      if (
        selectedUnit &&
        canUnitMove(selectedUnit, useGameStore.getState()) &&
        reachableSet.has(key)
      ) {
        moveUnit(selectedUnit.id, { x, y });
        return;
      }
      if (
        selectedUnit?.faction === Faction.PLAYER
        && canUnitMove(selectedUnit, useGameStore.getState())
      ) {
        const reason = explainBlockedMagePortalEntry(useGameStore.getState(), { x, y }, selectedUnit);
        if (reason) {
          triggerInvalidActionVfx(x, y);
          showInvalidReasonFloater(x, y, reason);
          return;
        }
      }

      // Priority 5a — Enemy building on tile (no enemy unit), player unit or player building can attack it
      if (tile.buildingId) {
        const b = buildings[tile.buildingId];
        if (b && b.faction === Faction.ENEMY && attackableSet.has(key)) {
          // Player unit attacks the building
          if (
            selectedUnit &&
            selectedUnit.faction === Faction.PLAYER &&
            canUnitAttack(selectedUnit, useGameStore.getState())
          ) {
            attackBuilding(selectedUnit.id, tile.buildingId);
            return;
          }
          // Player building (e.g. watchtower) attacks the enemy building
          if (
            selectedBuilding &&
            selectedBuilding.combatStats &&
            selectedBuilding.faction === Faction.PLAYER &&
            !selectedBuilding.hasAttackedThisTurn
          ) {
            buildingAttackBuilding(selectedBuilding.id, tile.buildingId);
            return;
          }
        }
      }

      // Priority 5b — Building on tile, select it
      // Cycle: building → terrain → building (or → unit on next tap if unit present)
      if (tile.buildingId) {
        if (selectedBuildingId === tile.buildingId) {
          selectTile({ x, y });
        } else {
          selectBuilding(tile.buildingId);
        }
        return;
      }

      // Priority 6 — Fallback: select the terrain tile if revealed, otherwise clear selection
      if (tile.isRevealed && !tile.isLava) {
        selectTile({ x, y });
      } else {
        clearSelection();
      }
    },
    [grid, selectedUnitId, selectedBuildingId, selectedUnit, selectedBuilding, attackableSet, healableSet, spellTargetSet, reachableSet, bridgeBuildTargetSet, trapPlacementTargetSet, units, buildings, selectUnit, selectBuilding, selectTile, clearSelection, moveUnit, attackUnit, attackBuilding, buildingAttackUnit, buildingAttackBuilding, healUnit, pendingHealerId, cancelHealMode, pendingSpellCast, castSpell, cancelSpellCast, pendingBridgeBuilderId, buildBridge, cancelBridgeBuildMode, pendingTrapSetterId, placeTrapAt, cancelTrapSetMode, isAnimating, triggerInvalidActionVfx, showInvalidReasonFloater],
  );

  // Right-click / tap-hold → deselect (only when not used for drag-panning)
  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      if (!rmbWasDragging.current) {
        clearSelection();
      }
      rmbWasDragging.current = false;
    },
    [clearSelection],
  );

  const handleViewportClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (isAnimating || dragState.current.isDragging) return;
    const target = event.target as Element | null;
    if (target?.closest?.('.grid-tile, .zoom-controls, button, [role="button"]')) return;
    clearSelection();
    if (useGameStore.getState().pendingSpellCast) cancelSpellCast();
  }, [isAnimating, clearSelection, cancelSpellCast]);

  // Long-press for touch deselect
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onTouchStart = useCallback(() => {
    longPressTimer.current = setTimeout(() => {
      clearSelection();
    }, 500);
  }, [clearSelection]);
  const onTouchEnd = useCallback(() => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  }, []);

  // ── Render ──
  const gridWidth = MAP.GRID_WIDTH * tileSize;
  const gridHeight = MAP.GRID_HEIGHT * tileSize;
  const fullWidth = (MAP.GRID_WIDTH + 2 * TERRAIN_RENDER.BORDER_COLS) * tileSize;

  return (
    <div
      className="grid-viewport"
      ref={viewportRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onClick={handleViewportClick}
      onContextMenu={handleContextMenu}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
    >
      {terrainMode === 'shader' && (
        <TerrainCanvas viewportRef={viewportRef} containerRef={containerRef} fogCanvasRef={fogCanvasRef} />
      )}
      <div
        className="grid-container"
        ref={containerRef}
        style={{
          ...MAGIC_PATH_CSS_VARS,
          width: fullWidth,
          height: gridHeight,
          // Transform origin is set to 0 0 so the scale is anchored at the
          // container origin, matching the offset arithmetic used throughout.
          transformOrigin: '0 0',
          ...getGridLineStyle(gridLines, zoom, terrainMode === 'shader'),
          ...(spellCasterPath ? { '--spell-target-color': MAGIC_PATH_COLORS[spellCasterPath].primary } : {}),
        }}
      >
        {terrainMode !== 'shader' && Array.from({ length: MAP.GRID_HEIGHT }, (_, y) => (
          <React.Fragment key={y}>
            <WallStripRow y={y} side="left" tileSize={tileSize} />
            <WallStripRow y={y} side="right" tileSize={tileSize} />
          </React.Fragment>
        ))}
        <div
          className="grid-playfield"
          style={{
            left: borderPx,
            top: 0,
            width: gridWidth,
            height: gridHeight,
            display: 'grid',
            gridTemplateColumns: `repeat(${MAP.GRID_WIDTH}, ${tileSize}px)`,
            gridTemplateRows: `repeat(${MAP.GRID_HEIGHT}, ${tileSize}px)`,
          }}
        >
          {grid.map((row, y) =>
            row.map((tile, x) => {
            const building = tile.buildingId ? buildings[tile.buildingId] : undefined;
            const unit = tile.unitId && deathGhosts.get(tile.unitId)?.variant !== 'dying-in-place'
              ? units[tile.unitId]
              : undefined;
            const key = posKey(x, y);
            const isReachable = reachableSet.has(key);
            const isAttackable = attackableSet.has(key);
            const isHealable = healableSet.has(key);
            const isSpellTarget = spellTargetSet.has(key);
            const isSpellBlocked = spellBlockedSet.has(key);
            const isBridgeBuildTarget = bridgeBuildTargetSet.has(key);
            const isLeashed = leashSet.has(key);
            const isLeashWarn = leashWarnSet.has(key);
            const isSlidePreview = slidePreviewSet.has(key);
            const isTunnelHole = tunnelHoleSet.has(key);
            const isEarthquakeIndicator = earthquakeSet.has(key);
            const isPortalEntrance = portalEntranceSet.has(key);
            const isPortalExit = portalExitSet.has(key);
            const isMagePortal = magePortalSet.has(key);
            const isSelected =
              (tile.unitId != null && tile.unitId === selectedUnitId) ||
              (tile.buildingId != null && tile.buildingId === selectedBuildingId) ||
              (selectedTilePos?.x === x && selectedTilePos?.y === y);

            return (
              <TileCell
                key={key}
                tile={tile}
                unit={unit}
                building={building}
                tileSize={tileSize}
                isReachable={isReachable}
                isAttackable={isAttackable}
                isTauntAttackBlocked={tauntBlockedAttackSet.has(key)}
                isTauntGuidanceTarget={tauntGuidanceTargetSet.has(key)}
                tauntGuidanceEpoch={tauntGuidanceEpoch}
                isHealable={isHealable}
                isSpellTarget={isSpellTarget}
                isPortalFirstEndpoint={pendingPortalFirstSet.has(key)}
                isSpellBlocked={isSpellBlocked}
                isBridgeBuildTarget={isBridgeBuildTarget}
                isTrapPlacementTarget={trapPlacementTargetSet.has(key)}
                isLeashed={isLeashed}
                isLeashWarn={isLeashWarn}
                isSlidePreview={isSlidePreview}
                isSelected={isSelected}
                strongholdTotalCap={strongholdTotalCap}
                recruitmentUsage={recruitmentUsage}
                onClick={() => handleTileClick(x, y)}
                isTunnelHole={isTunnelHole}
                isEarthquakeIndicator={isEarthquakeIndicator}
                isPortalEntrance={isPortalEntrance}
                isPortalExit={isPortalExit}
                isMagePortal={isMagePortal}
              />
            );
            }),
          )}
          <CaptureIndicatorLayer tileSize={tileSize} />
          <BuildIndicatorLayer tileSize={tileSize} />
          <LevelUpIndicatorLayer tileSize={tileSize} />
          <DamageFloaterLayer tileSize={tileSize} />
          <LeashLineLayer tileSize={tileSize} />
          <CrystalTowerConnectionLayer tileSize={tileSize} />
          <CharcoalKilnConnectionLayer tileSize={tileSize} />
          <LumberMillConnectionLayer tileSize={tileSize} />
          <ProjectileLayer />
          <SlideKillGhostLayer tileSize={tileSize} />
          <ShockwaveLayer />
          <CleaveVfxLayer tileSize={tileSize} />
          <TileVfxLayer tileSize={tileSize} />
          <LineVfxLayer tileSize={tileSize} />
        </div>
      </div>
      {terrainMode === 'shader' && <canvas ref={fogCanvasRef} className="terrain-fog-canvas" aria-hidden="true" />}
      <div className="zoom-controls">
        <button disabled={resonanceOverview} onClick={() => handleZoomButton(-RENDER.ZOOM_STEP)}>−</button>
        <button disabled={resonanceOverview} onClick={() => handleZoomButton(+RENDER.ZOOM_STEP)}>+</button>
      </div>
    </div>
  );
}

const WallStripRow = React.memo(function WallStripRow({
  y,
  side,
  tileSize,
}: {
  y: number;
  side: 'left' | 'right';
  tileSize: number;
}) {
  const edgeX = side === 'left' ? 0 : MAP.GRID_WIDTH - 1;
  const edgeFogFree = useGameStore((state) => {
    const tile = state.grid[y]?.[edgeX];
    return !!tile && isFogFree(tile, y);
  });
  const lavaFlowHere = useTerrainTransitionStore((state) => state.lavaFlow?.row === y);
  const sprite = edgeFogFree || lavaFlowHere ? TILE_SPRITE.barrier : TILE_SPRITE.unrevealed;
  const borderPx = TERRAIN_RENDER.BORDER_COLS * tileSize;

  return (
    <div
      className={`wall-strip-row wall-strip-row--${side}`}
      aria-hidden="true"
      style={{
        left: side === 'left' ? 0 : borderPx + MAP.GRID_WIDTH * tileSize,
        top: y * tileSize,
        width: borderPx,
        height: tileSize,
        ...(sprite ? { backgroundImage: `url("${sprite}")`, backgroundSize: `${tileSize}px ${tileSize}px` } : {}),
      }}
    >
      {!sprite && Array.from({ length: TERRAIN_RENDER.BORDER_COLS }, (_, index) => (
        <MissingSprite key={index} size={tileSize} />
      ))}
    </div>
  );
});

// ============================================================================
// TILE CELL (memoised)
// ============================================================================

interface TileCellProps {
  tile: Tile;
  unit: Unit | undefined;
  building: Building | undefined;
  tileSize: number;
  isReachable: boolean;
  isAttackable: boolean;
  isTauntAttackBlocked: boolean;
  isTauntGuidanceTarget: boolean;
  tauntGuidanceEpoch: number;
  isHealable: boolean;
  isSpellTarget: boolean;
  isPortalFirstEndpoint: boolean;
  /** True when this tile holds a spell target blocked only by terrain legality (Transpose second pick). */
  isSpellBlocked: boolean;
  /** True when this canyon tile is a valid bridge-build target for the pending builder. */
  isBridgeBuildTarget: boolean;
  isTrapPlacementTarget: boolean;
  isLeashed: boolean;
  isLeashWarn: boolean;
  /** Whether this tile is the predicted slide destination from an adjacent FROZEN tile. */
  isSlidePreview: boolean;
  isSelected: boolean;
  /** Pre-computed total population cap for STRONGHOLD buildings (farmers + nobles, including tech mods). */
  strongholdTotalCap: number;
  /** Pre-computed recruitment usage per building type (current units / cap). */
  recruitmentUsage: Partial<Record<BuildingType, { current: number; limit: number }>>;
  onClick: () => void;
  /** True when a TUNNEL unit is DIGGING_IN or UNDERGROUND here — show hole sprite. */
  isTunnelHole: boolean;
  /** True when a TUNNEL unit is EMERGING here — show earthquake indicator. */
  isEarthquakeIndicator: boolean;
  /** True when an active portal entrance is on this tile. */
  isPortalEntrance: boolean;
  /** True when an active portal exit is on this tile. */
  isPortalExit: boolean;
  /** True when this tile is an endpoint of a player-cast Mage Portal. */
  isMagePortal: boolean;
}

function TileCellInner({
  tile,
  unit,
  building,
  tileSize,
  isReachable,
  isAttackable,
  isTauntAttackBlocked,
  isTauntGuidanceTarget,
  tauntGuidanceEpoch,
  isHealable,
  isSpellTarget,
  isPortalFirstEndpoint,
  isSpellBlocked,
  isBridgeBuildTarget,
  isTrapPlacementTarget,
  isLeashed,
  isLeashWarn,
  isSlidePreview,
  isSelected,
  strongholdTotalCap,
  recruitmentUsage,
  onClick,
  isTunnelHole,
  isEarthquakeIndicator,
  isPortalEntrance,
  isPortalExit,
  isMagePortal,
}: TileCellProps) {
  const buildingIconSize = tileSize;
  const graveZone = useGameStore((state) => tile.isRevealed
    ? getGraveZoneMap(state.buildings).get(posKey(tile.position.x, tile.position.y)) ?? null
    : null);
  const terrainShader = useTerrainRenderMode() === 'shader';
  const lavaBurning = useTerrainTransitionStore((state) => state.lavaFlow?.row === tile.position.y);
  const fogFree = isFogFree(tile, tile.position.y, lavaBurning ? tile.position.y : undefined);
  const [fogFading, setFogFading] = useState(false);
  const wasFogFreeRef = useRef(fogFree);

  useEffect(() => {
    const wasFogFree = wasFogFreeRef.current;
    wasFogFreeRef.current = fogFree;
    if (wasFogFree || !fogFree || terrainShader) return;
    const frameId = requestAnimationFrame(() => setFogFading(true));
    return () => cancelAnimationFrame(frameId);
  }, [fogFree, terrainShader]);

  // ── Tile sprite path ──
  // Ruin tiles use the underlying terrain as their base; the ruin graphic is
  // rendered as a separate overlay so its transparent areas show the ground.
  // When the tile has an active status and a dedicated status sprite exists for
  // that terrain+status combination, it replaces the plain base terrain sprite.
  const tileStatusSpritePath: string | undefined =
    tile.isRevealed && tile.status
      ? TILE_STATUS_SPRITE[tile.terrainType]?.[tile.status]
      : undefined;
  const tileSpritePath: string | undefined = tile.isLava
    ? TILE_SPRITE['lava']
    : !fogFree
      ? TILE_SPRITE['unrevealed']
      : (tileStatusSpritePath ?? TILE_SPRITE[tile.terrainType]);

  // ── Ruin overlay sprite (rendered on top of terrain, like a building) ──
  const ruinSpritePath: string | undefined = tile.isRevealed
    ? tile.isStrongholdRuin
      ? TILE_SPRITE['strongholdRuin']
      : tile.isRuin
        ? TILE_SPRITE['ruin']
        : undefined
    : undefined;

  const [tileSpriteError, setTileSpriteError] = useState(false);
  const [ruinSpriteError, setRuinSpriteError] = useState(false);
  const showTileImg = typeof tileSpritePath === 'string' && tileSpritePath !== '' && !tileSpriteError;
  const showRuinOverlay = typeof ruinSpritePath === 'string' && ruinSpritePath !== '' && !ruinSpriteError;

  // Lava preview overlay (only on discovered tiles)
  const overlay =
    tile.isRevealed && tile.isLavaPreview && !tile.isLava
      ? RENDER.COLORS.LAVA_PREVIEW_OVERLAY
      : null;

  // Highlight overlays
  let highlightOverlay: string | null = null;
  if (isTrapPlacementTarget) highlightOverlay = RENDER.COLORS.TRAP_PLACEMENT_OVERLAY;
  else if (isHealable) highlightOverlay = RENDER.COLORS.HEALABLE_OVERLAY;
  else if (isBridgeBuildTarget) highlightOverlay = RENDER.COLORS.REACHABLE_OVERLAY;
  else if (isAttackable) highlightOverlay = RENDER.COLORS.ATTACKABLE_OVERLAY;
  else if (isReachable) highlightOverlay = RENDER.COLORS.REACHABLE_OVERLAY;

  const showUnit = unit && tile.isRevealed &&
    unit.tunnelState !== 'UNDERGROUND' && unit.tunnelState !== 'EMERGING';
  const showBuilding = building && tile.isRevealed;

  // Terrain resource overlay (forest / mountain shown on top of grass when no building)
  const terrainResourcePath = tile.isRevealed && !building && !tile.isLava
    ? TERRAIN_RESOURCE_SPRITE[tile.terrainType]
    : undefined;
  const [terrainResSpriteError, setTerrainResSpriteError] = useState(false);
  const showTerrainResource = typeof terrainResourcePath === 'string' && terrainResourcePath !== '' && !terrainResSpriteError;
  const objectStatus = tile.isRevealed && !tile.isLava
    ? lavaBurning ? TileStatus.BURNING : tile.status ?? null
    : null;
  const statusTerrainResourcePath = useStatusSprite(terrainResourcePath, objectStatus);
  const statusRuinSpritePath = useStatusSprite(ruinSpritePath, objectStatus);

  // Shared style for full-tile overlay images (terrain resource, ruin, etc.)
  const fullTileOverlayStyle: React.CSSProperties = {
    position: 'absolute',
    inset: 0,
    width: '100%',
    height: '100%',
    objectFit: 'cover',
    zIndex: 1,
  };

  // Corruption visual overlay for MAGMA_SPYR and EMBER_NEST buildings
  const corruptionOverlayClass =
    showBuilding && building
      ? building.type === BuildingType.MAGMASPYR
        ? 'corruption-magmaspyr'
        : building.type === BuildingType.EMBERNEST
          ? 'corruption-embernest'
          : null
      : null;

  // Population display for player-owned FARM, PATRICIANHOUSE, and STRONGHOLD
  const showPopulation =
    showBuilding &&
    building &&
    building.faction === Faction.PLAYER &&
    (building.type === BuildingType.FARM || building.type === BuildingType.PATRICIANHOUSE || building.type === BuildingType.STRONGHOLD);

  // Unit-limit badge for player-owned recruitment buildings
  const unlockedUnits = useGameStore((s) => s.unlockedUnits);
  const showUnitLimit =
    showBuilding &&
    building &&
    building.faction === Faction.PLAYER &&
    recruitmentUsage[building.type as BuildingType] !== undefined &&
    canBuildingEverRecruit({ unlockedUnits }, building);

  const isResonating =
    (building?.type === BuildingType.CRYSTAL_CHAMBER || building?.type === BuildingType.CRYSTAL_CAVE) &&
    (building?.resonanceTurnsRemaining ?? 0) > 0;
  const isGraveCurseActive = useGameStore((state) =>
    !!tile.isRevealed && !!unit && getGravestoneDefensePenalty(state, unit) > 0,
  );
  const isCrystalActivating = useCombatAnimationStore((s) => {
    const animation = building ? s.buildingAnimations.get(building.id) : undefined;
    return animation === 'CRYSTAL_ACTIVATE' || animation === 'CRYSTAL_RECHARGE' ||
      (typeof animation === 'object' && animation !== null);
  });
  const isCrystalRecharging = useCombatAnimationStore((s) => {
    const animation = building ? s.buildingAnimations.get(building.id) : undefined;
    return animation === 'CRYSTAL_RECHARGE' ||
      (typeof animation === 'object' && animation?.type === 'CRYSTAL_RECHARGE');
  });
  const crystalActivationDuration = useCombatAnimationStore((s) => {
    const animation = building ? s.buildingAnimations.get(building.id) : undefined;
    return typeof animation === 'object' ? animation.durationMs : ANIMATION.RESONANCE_NODE_IMPACT_MS;
  });
  const isGravestoneRising = useCombatAnimationStore((s) =>
    !!building && showBuilding && tile.isRevealed && s.buildingAnimations.get(building.id) === 'GRAVESTONE_RISE',
  );

  const tileFlashEntry = useCombatAnimationStore(
    (s) => s.tileFlashes.get(`${tile.position.x},${tile.position.y}`),
  );

  // Building sprite selection:
  // - Enemy buildings use ENEMY_BUILDING_SPRITE when a faction-specific override exists.
  // - Player buildings use PLAYER_BUILDING_SPRITE when a faction-specific override exists.
  // - Neutral resource nodes (MINE, WOODCUTTER) use RESOURCE_SPRITE.
  // - Active (resonating) Crystal Chambers use CRYSTAL_CHAMBER_ACTIVE_SPRITE.
  // - Active (resonating) Crystal Caves use CRYSTAL_CAVE_ACTIVE_SPRITE.
  // - Bridges use the sprite matching their orientation.
  // - All other buildings use BUILDING_SPRITE directly.
  const buildingSpritePath = building ? getBuildingSpritePath(building) : undefined;
  const statusBuildingSpritePath = useStatusSprite(buildingSpritePath, objectStatus);
  const [buildingSpriteError, setBuildingSpriteError] = useState(false);
  const [prevBuildingSpritePath, setPrevBuildingSpritePath] = useState(buildingSpritePath);
  if (buildingSpritePath !== prevBuildingSpritePath) {
    setPrevBuildingSpritePath(buildingSpritePath);
    setBuildingSpriteError(false);
  }
  const buildingExhaustedFilter = building && building.combatStats && building.hasAttackedThisTurn
    ? RENDER.UNIT_EXHAUSTED_FILTER
    : undefined;

  return (
    <div
      className={[
        'grid-tile',
        isSelected && 'tile-selected',
        isResonating && 'tile--resonating',
        isGraveCurseActive && 'tile--grave-curse',
        isCrystalActivating && 'tile--crystal-activating',
        isCrystalRecharging && 'tile--crystal-recharging',
        isGravestoneRising && 'tile--gravestone-rise',
        isCrystalActivating && building?.type === BuildingType.CRYSTAL_CAVE && 'tile--crystal-cave',
        isLeashWarn ? 'tile--leash-warn' : isLeashed ? 'tile--leashed' : null,
      ].filter(Boolean).join(' ')}
      style={{
        width: tileSize,
        height: tileSize,
        '--fog-lift-duration': `${getTerrainLook().terrain.fog.liftMs}ms`,
        ...(isCrystalActivating && { '--crystal-activate-duration': `${crystalActivationDuration}ms` }),
        ...(isGravestoneRising && {
          '--gravestone-rise-duration': `${ANIMATION.GRAVESTONE_RISE_MS}ms`,
          '--gravestone-dust-color': RENDER.COLORS.STONE_SKIN,
        }),
      } as React.CSSProperties}
      onClick={onClick}
    >
      {/* tile sprite or missing-sprite placeholder */}
      {!terrainShader && (showTileImg ? (
        <img
          src={tileSpritePath}
          alt=""
          onError={() => setTileSpriteError(true)}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            zIndex: 0,
          }}
        />
      ) : tile.terrainType === TileType.CANYON ? (
        <div style={{ position: 'absolute', inset: 0, zIndex: 0, backgroundColor: RENDER.COLORS.CANYON, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <svg width="100%" height="100%" viewBox="0 0 100 100" style={{ position: 'absolute', inset: 0 }}>
            <line x1="30" y1="10" x2="35" y2="90" stroke="#3D2A12" strokeWidth="2" opacity="0.6" />
            <line x1="60" y1="5" x2="55" y2="85" stroke="#3D2A12" strokeWidth="1.5" opacity="0.5" />
            <line x1="70" y1="20" x2="75" y2="70" stroke="#3D2A12" strokeWidth="1" opacity="0.4" />
          </svg>
        </div>
      ) : tile.terrainType === TileType.WATER ? (
        <div style={{ position: 'absolute', inset: 0, zIndex: 0, backgroundColor: RENDER.COLORS.WATER, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <svg width="100%" height="100%" viewBox="0 0 100 100" style={{ position: 'absolute', inset: 0 }}>
            <path d="M10 40 Q25 35 40 40 Q55 45 70 40 Q85 35 95 40" fill="none" stroke="rgba(255,255,255,0.35)" strokeWidth="2" />
            <path d="M5 55 Q20 50 35 55 Q50 60 65 55 Q80 50 95 55" fill="none" stroke="rgba(255,255,255,0.3)" strokeWidth="2" />
            <path d="M10 70 Q25 65 40 70 Q55 75 70 70 Q85 65 95 70" fill="none" stroke="rgba(255,255,255,0.25)" strokeWidth="1.5" />
          </svg>
        </div>
      ) : (
        <div style={{ position: 'absolute', inset: 0, zIndex: 0 }}>
          <MissingSprite size={tileSize} />
        </div>
      ))}

      {/* lava-preview overlay */}
      {!terrainShader && overlay && <div className="tile-overlay tile-lava-preview" style={{ backgroundColor: overlay }} />}
      {isGraveCurseActive && <div className="tile-overlay grave-curse-glow" />}

      {/* terrain resource overlay (forest / mountain on top of grass) */}
      {showTerrainResource && (
        <>
          <div className={tile.terrainType === TileType.FOREST ? 'forest-contact-shadow' : 'building-contact-shadow'} />
          <img
            src={statusTerrainResourcePath}
            alt=""
            onError={() => setTerrainResSpriteError(true)}
            style={fullTileOverlayStyle}
          />
        </>
      )}

      {/* ruin overlay — rendered on top of the terrain tile so transparent
          areas in the ruin PNG reveal the ground beneath */}
      {showRuinOverlay && (
        <>
          <div className="building-contact-shadow" />
          <img
            src={statusRuinSpritePath}
            alt=""
            onError={() => setRuinSpriteError(true)}
            style={fullTileOverlayStyle}
          />
        </>
      )}

      {/* corruption visual overlay */}
      {corruptionOverlayClass && <div className={`tile-overlay ${corruptionOverlayClass}`} />}

      {/* corrupted and burning terrain fallbacks */}
      {!terrainShader && tile.status === TileStatus.CORRUPTED && tile.isRevealed && !tileStatusSpritePath && <div className="tile-overlay tile--corrupted" />}
      {!terrainShader && tile.status === TileStatus.BURNING && tile.isRevealed && !tileStatusSpritePath && <div className="tile-overlay tile--burning" />}

      {!terrainShader && tile.isRevealed && !tile.isLava && <GraveZoneOverlay zone={graveZone} tile={tile} />}

      {/* highlight overlay */}
      {highlightOverlay && (
        <div className="tile-overlay tile-highlight" style={{ backgroundColor: highlightOverlay }} />
      )}

      {/* spell target overlay */}
      {isSpellTarget && <div className="tile-overlay tile--spell-target" />}
      {isPortalFirstEndpoint && <div className="tile-overlay tile--portal-first" />}

      {/* blocked spell target overlay — Transpose swap that fails terrain legality */}
      {isSpellBlocked && <div className="tile-overlay tile--spell-blocked" />}

      {isTauntAttackBlocked && (
        <div
          className="tile-overlay tile--attack-taunt-blocked"
          style={{
            '--taunt-blocked-color': RENDER.COLORS.TAUNT_BLOCKED,
            '--taunt-blocked-duration': `${ANIMATION.TAUNT_BLOCKED_PULSE_MS}ms`,
          } as React.CSSProperties}
        />
      )}
      {isTauntGuidanceTarget && (
        <div
          key={tauntGuidanceEpoch}
          className="tile-overlay tile--taunt-guidance"
          style={{
            '--taunt-guidance-duration': `${ANIMATION.TAUNT_GUIDANCE_MS}ms`,
            '--taunt-guidance-color': RENDER.COLORS.TAUNT_GUIDANCE,
          } as React.CSSProperties}
        />
      )}

      {/* slide-preview overlay — secondary destination when moving onto a FROZEN tile */}
      {isSlidePreview && <div className="tile-overlay tile--slide-preview" />}

      {!terrainShader && tile.status === TileStatus.CRYSTALLINE && tile.isRevealed && (
        <div
          className="tile-overlay tile--crystalline-glint"
          style={{
            '--crystalline-glint-cycle': `${ANIMATION.CRYSTALLINE_GLINT_CYCLE_MS}ms`,
            '--crystalline-glint-delay': `${-((tile.position.x * ANIMATION.CRYSTALLINE_GLINT_X_OFFSET_MS + tile.position.y * ANIMATION.CRYSTALLINE_GLINT_Y_OFFSET_MS) % ANIMATION.CRYSTALLINE_GLINT_CYCLE_MS)}ms`,
          } as React.CSSProperties}
        />
      )}

      {/* tunnel hole overlay — shown while a TUNNEL unit is DIGGING_IN or UNDERGROUND */}
      {isTunnelHole && tile.isRevealed && (
        TUNNEL_HOLE_SPRITE
          ? <img src={TUNNEL_HOLE_SPRITE} alt="" className="tile-overlay" style={{ width: tileSize, height: tileSize, objectFit: 'cover' }} />
          : <div className="tile-overlay tile--tunnel-hole" />
      )}

      {/* earthquake indicator — shown while a TUNNEL unit is about to emerge */}
      {isEarthquakeIndicator && tile.isRevealed && (
        TUNNEL_EARTHQUAKE_SPRITE
          ? <img src={TUNNEL_EARTHQUAKE_SPRITE} alt="" className="tile-overlay" style={{ width: tileSize, height: tileSize, objectFit: 'cover' }} />
          : <div className="tile-overlay tile--tunnel-earthquake" />
      )}

      {/* portal entrance overlay — shown while an active portal entrance is on this tile */}
      {isPortalEntrance && tile.isRevealed && (
        (isMagePortal ? MAGE_PORTAL_SPRITE : PORTAL_ENTRANCE_SPRITE)
          ? <img src={isMagePortal ? MAGE_PORTAL_SPRITE : PORTAL_ENTRANCE_SPRITE} alt="" className="tile-overlay" style={{ width: tileSize, height: tileSize, objectFit: 'cover' }} />
          : <div className="tile-overlay tile--portal-entrance" />
      )}

      {/* portal exit overlay — shown while an active portal exit is on this tile */}
      {isPortalExit && tile.isRevealed && (
        PORTAL_EXIT_SPRITE
          ? <img src={PORTAL_EXIT_SPRITE} alt="" className="tile-overlay" style={{ width: tileSize, height: tileSize, objectFit: 'cover' }} />
          : <div className="tile-overlay tile--portal-exit" />
      )}

      {/* crystal chamber activation VFX overlay */}
      {isCrystalActivating && (
        <div className="tile-crystal-activate-overlay" />
      )}

      {/* zone cleared per-tile flash overlay */}
      {tileFlashEntry && (
        <div
          className={`tile-clear-flash-overlay${tileFlashEntry.variant ? ` tile-clear-flash-overlay--${tileFlashEntry.variant}` : ''}`}
          style={{ '--tile-clear-flash-duration': `${tileFlashEntry.durationMs}ms` } as React.CSSProperties}
        />
      )}

      {/* building sprite or missing-sprite */}
      {showBuilding && building && (
        <>
          {/* contact shadow sits behind the building sprite */}
          <div className="building-contact-shadow" />
          {typeof buildingSpritePath === 'string' && buildingSpritePath !== '' && !buildingSpriteError ? (
            <img
              src={statusBuildingSpritePath}
              className="tile-building-img"
              width={buildingIconSize}
              height={buildingIconSize}
              alt=""
              onError={() => setBuildingSpriteError(true)}
              style={{
                filter: buildingExhaustedFilter,
              }}
            />
          ) : (
            <div className="tile-building" style={{ filter: buildingExhaustedFilter }}>
              <MissingSprite size={buildingIconSize} />
            </div>
          )}
        </>
      )}

      {showBuilding && building && building.combatStats && building.faction && building.hp < building.maxHp && (
        <div
          className="hp-bar-wrapper building-hp-bar"
          style={
            {
              '--color-hp-red': RENDER.COLORS.HP_RED,
              '--color-hp-green': RENDER.COLORS.HP_GREEN,
            } as React.CSSProperties
          }
        >
          <div className="hp-bar-fill" style={{ width: `${(building.hp / building.maxHp) * 100}%` }} />
        </div>
      )}

      {/* stacked badges at bottom-center: population (FARM/PATRICIANHOUSE/STRONGHOLD)
          and/or unit-limit (recruitment buildings).  Rendered in a shared flex column
          so that when both are present (e.g. STRONGHOLD) they stack without overlap. */}
      {(showPopulation || showUnitLimit) && building && (() => {
        const popBadge = showPopulation && (() => {
          const popCount = building.type === BuildingType.STRONGHOLD
            ? building.populationCount + building.strongholdNobles
            : building.populationCount;
          const capDisplay = building.type === BuildingType.STRONGHOLD
            ? strongholdTotalCap
            : getEffectiveHousingPopulationCap(useGameStore.getState(), building);
          return <div className="population-badge">👥{popCount}/{capDisplay}</div>;
        })();
        const unitBadge = showUnitLimit && (() => {
          const usage = recruitmentUsage[building.type as BuildingType]!;
          const badgeEmoji = '⚔️';
          return <div className="unit-limit-badge">{badgeEmoji}{usage.current}/{usage.limit}</div>;
        })();
        return (
          <div className="building-badges">
            {popBadge}
            {unitBadge}
          </div>
        );
      })()}

      {/* unit rendering */}
      {showUnit && unit && (
        <>
          {/* contact shadow sits behind the unit sprite */}
          <div className="unit-contact-shadow" />
          <UnitBadge unit={unit} tileSize={tileSize} />
        </>
      )}
      {fogFading && (
        <img
          src={TILE_SPRITE['unrevealed']}
          alt=""
          className="tile-fog-lift"
          onAnimationEnd={() => setFogFading(false)}
        />
      )}
    </div>
  );
}

const TileCell = React.memo(TileCellInner);

function GraveZoneOverlay({ zone, tile }: { zone: GraveZoneCell | null; tile: Tile }) {
  const [leaving, setLeaving] = useState<GraveZoneCell | null>(null);
  const previous = useRef(zone);
  const key = zone ? `${zone.zone}:${zone.sourceX}:${zone.sourceY}:${zone.order}` : null;
  const [initialZoneKey, setInitialZoneKey] = useState(key);
  if (initialZoneKey !== null && initialZoneKey !== key) setInitialZoneKey(null);
  const mounted = useRef(false);
  const enterFinished = useRef(false);
  const zoneType = zone?.zone;
  const sourceX = zone?.sourceX;
  const sourceY = zone?.sourceY;
  const order = zone?.order;

  useEffect(() => {
    const isInitialMount = !mounted.current;
    mounted.current = true;
    const old = previous.current;
    previous.current = zoneType !== undefined && sourceX !== undefined && sourceY !== undefined && order !== undefined
      ? { zone: zoneType, sourceX, sourceY, order }
      : null;
    const oldKey = old ? `${old.zone}:${old.sourceX}:${old.sourceY}:${old.order}` : null;
    if (oldKey === key) {
      if (isInitialMount && key !== null) enterFinished.current = true;
      return;
    }
    const previousEntryFinished = enterFinished.current;
    enterFinished.current = false;
    const frame = requestAnimationFrame(() => setLeaving(previousEntryFinished ? old : null));
    const timer = setTimeout(() => setLeaving(null), ANIMATION.GRAVE_ZONE_LEAVE_MS);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [key, zoneType, sourceX, sourceY, order]);

  if (!tile.isRevealed) return null;
  const style = {
    '--grave-zone-cycle': `${ANIMATION.GRAVE_ZONE_CYCLE_MS}ms`,
    '--grave-zone-delay': `${-((tile.position.x * ANIMATION.GRAVE_ZONE_X_OFFSET_MS + tile.position.y * ANIMATION.GRAVE_ZONE_Y_OFFSET_MS) % ANIMATION.GRAVE_ZONE_CYCLE_MS)}ms`,
    '--grave-zone-enter': `${ANIMATION.GRAVE_ZONE_ENTER_MS}ms`,
    '--grave-zone-leave': `${ANIMATION.GRAVE_ZONE_LEAVE_MS}ms`,
    '--grave-zone-enter-delay': zone
      ? `${edgeCircleDistance(zone.sourceX, zone.sourceY, tile.position.x, tile.position.y) * ANIMATION.GRAVE_ZONE_ENTER_STAGGER_MS}ms`
      : '0ms',
  } as React.CSSProperties;
  return (
    <>
      {leaving && <div className={`tile-overlay tile-zone tile-zone--${leaving.zone.toLowerCase().replace(/_/g, '-')} tile-zone--leaving`} style={style} />}
      {zone && (
        <div
          key={key}
          className={`tile-overlay tile-zone tile-zone--${zone.zone.toLowerCase().replace(/_/g, '-')}${key === initialZoneKey ? ' tile-zone--initial' : ''}`}
          onAnimationEnd={(event) => {
            if (event.animationName === 'graveZoneEnter') enterFinished.current = true;
          }}
          style={style}
        />
      )}
    </>
  );
}

// ============================================================================
// UNIT BADGE
// ============================================================================

function useLavaDrainHp(currentHp: number, drain: { startedAt: number; durationMs: number } | null): number {
  const [displayedHp, setDisplayedHp] = useState<{ startedAt: number; hp: number } | null>(null);
  const reducedMotion = isReducedMotion();
  const startedAt = drain?.startedAt;
  const durationMs = drain?.durationMs;

  useEffect(() => {
    if (startedAt === undefined || durationMs === undefined || reducedMotion || durationMs <= 0) return;
    let frame = 0;
    const update = (now: number) => {
      const progress = Math.max(0, Math.min(1, (now - startedAt) / durationMs));
      const nextHp = Math.ceil(currentHp * (1 - progress));
      setDisplayedHp((previous) =>
        previous?.startedAt === startedAt && previous.hp === nextHp
          ? previous
          : { startedAt, hp: nextHp }
      );
      if (nextHp > 0) frame = requestAnimationFrame(update);
    };
    frame = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frame);
  }, [currentHp, durationMs, reducedMotion, startedAt]);

  if (startedAt === undefined || durationMs === undefined) return currentHp;
  if (reducedMotion || durationMs <= 0) return 0;
  return Math.min(currentHp, displayedHp?.startedAt === startedAt ? displayedHp.hp : currentHp);
}

function UnitBadge({ unit, tileSize }: { unit: Unit; tileSize: number }) {
  const { formatNumber, t } = useText();
  const spriteUnit = useGameStore((state) => state.units[unit.id] ?? unit);
  const drain = useTerrainTransitionStore((state) =>
    state.lavaFlow?.row === unit.position.y ? state.lavaFlow : null
  );
  const displayedHp = useLavaDrainHp(unit.stats.currentHp, drain);
  const isLavaDraining = drain !== null;
  const [drainVisualStartedAt, setDrainVisualStartedAt] = useState<number | null>(null);
  const reducedMotion = isReducedMotion();
  const drainStartedAt = drain?.startedAt;
  const drainDurationMs = drain?.durationMs;
  useEffect(() => {
    if (drainStartedAt === undefined || drainDurationMs === undefined || reducedMotion || drainDurationMs <= 0) return;
    const frame = requestAnimationFrame(() => setDrainVisualStartedAt(drainStartedAt));
    return () => cancelAnimationFrame(frame);
  }, [drainStartedAt, drainDurationMs, reducedMotion]);
  const showDrainFill = isLavaDraining && (
    reducedMotion || (drainDurationMs ?? 0) <= 0 || drainVisualStartedAt === drainStartedAt
  );
  const hpPct = (displayedHp / unit.stats.maxHp) * 100;
  const unitEmojiSize = tileSize;

  // Unit sprite selection — faction-specific overrides take priority over UNIT_SPRITE.
  const unitSpritePath =
    spriteUnit.type === UnitType.CRYSTAL_KHYRON && isKhyronResonanceActive(spriteUnit)
      ? CRYSTAL_KHYRON_ACTIVE_SPRITE
      : getFactionUnitSpritePath(spriteUnit.type, spriteUnit.faction);
  const [unitSpriteError, setUnitSpriteError] = useState(false);
  const [prevUnitSpritePath, setPrevUnitSpritePath] = useState(unitSpritePath);
  if (unitSpritePath !== prevUnitSpritePath) {
    setPrevUnitSpritePath(unitSpritePath);
    setUnitSpriteError(false);
  }
  const showUnitImg = typeof unitSpritePath === 'string' && unitSpritePath !== '' && !unitSpriteError;

  const currentTurn = useGameStore((s) => s.turn);
  const previousDeathlessHpRef = useRef(unit.stats.currentHp);
  const hasDeathless = unit.tags.includes(UnitTag.DEATHLESS);
  const hasEmbalmed = unit.tags.includes(UnitTag.EMBALMED);
  const hasActiveBerserk = unit.faction === Faction.PLAYER && isBerserkActive(unit);
  const isDeathlessFinalTurn =
    hasDeathless && currentTurn >= (unit.deathlessUntilTurn ?? Number.POSITIVE_INFINITY);
  useEffect(() => {
    const previousHp = previousDeathlessHpRef.current;
    previousDeathlessHpRef.current = unit.stats.currentHp;
    if (
      hasDeathless
      && previousHp > MAGE.DEATHLESS_MINIMUM_HP
      && unit.stats.currentHp === MAGE.DEATHLESS_MINIMUM_HP
    ) {
      useFloaterStore.getState().addFloater({
        value: 0,
        label: `⏳ ${t('tag.DEATHLESS.label')}`,
        x: unit.position.x,
        y: unit.position.y,
        isEnemy: false,
        floaterType: 'revive',
      });
    }
  }, [hasDeathless, unit.stats.currentHp, unit.position.x, unit.position.y, t]);
  const selectedUnitId = useGameStore((s) => s.selectedUnitId);
  const isSelectedMage = selectedUnitId === unit.id && isMageUnit(unit);
  const mageCanCast = useGameStore((s) => {
    const liveUnit = s.units[unit.id] ?? unit;
    return isMageUnit(liveUnit) && canUnitCast(liveUnit, s);
  });
  const mageCastBudgetSpent = useGameStore((s) =>
    isMageUnit(unit) && (unit.spellsCastThisTurn ?? 0) >= getMageCastBudget(s, unit)
  );
  const magePath = getMagePath(unit);
  const isStunned = unit.pinnedUntilTurn >= currentTurn;
  const suppressedTags = useGameStore((s) => getSuppressedTagsForUnit(s, unit));
  const hasSuppressedCombatTags = !!suppressedTags && unit.tags.some((tag) => suppressedTags.has(tag));
  const suppressionDisplayTag = hasSuppressedCombatTags
    ? unit.faction === Faction.PLAYER ? UnitTag.CORRUPTED : UnitTag.CRYSTALLINE
    : null;
  const hasCorruptionBoundDebuff = useGameStore(
    (s) => unit.faction === Faction.PLAYER && isCorruptionBoundDrainActive(s, unit)
  );

  const hasDebuff = useGameStore((s) =>
    hasUnitDebuffMarker(s, s.units[unit.id] ?? unit)
  );

  const isExhausted = useGameStore((s) => {
    const liveUnit = s.units[unit.id] ?? unit;
    return isUnitDisplayExhausted(liveUnit, s);
  });

  const anim = useCombatAnimationStore((s) => s.unitAnimations.get(unit.id));

  const ANIM_CLASS_MAP: Partial<Record<string, string>> = {
    HIT: 'anim-hit',
    DYING: 'anim-dying',
    LEVEL_UP: 'anim-levelup',
    RISE: 'anim-rise',
    XP_GAIN: 'anim-xpgain',
    CRYSTAL_ACTIVATE: 'unit--crystal-activating',
    TRANSFORM_TO_DEMON: 'unit--transforming',
    DEFECT_TO_ENEMY: 'unit--defecting',
  };
  const animClass = (anim ? (ANIM_CLASS_MAP[anim.type] ?? '') : '');

  const animStyle: React.CSSProperties | undefined =
    anim?.type === 'LUNGE' || anim?.type === 'RECOIL'
      ? {
          transform: `translate(${anim.dx}px, ${anim.dy}px)`,
          transition: `transform ${anim.type === 'LUNGE' ? ANIMATION.MELEE_LUNGE_DURATION_MS / 2 : ANIMATION.RANGED_RECOIL_DURATION_MS}ms ease-out`,
        }
      : anim?.type === 'SLIDE'
        ? ({
            '--slide-start-x': `${anim.dx}px`,
            '--slide-start-y': `${anim.dy}px`,
            animation: `slide-from-ice ${ANIMATION.SLIDE_DURATION_MS}ms ease-in ${ANIMATION.SLIDE_PAUSE_MS}ms both`,
          } as React.CSSProperties)
        : undefined;

  const isEmberling = unit.type === UnitType.EMBERLING;
  const stoneSkinHp = unit.stoneSkinHp ?? 0;
  const hasStoneSkin = unit.tags.includes(UnitTag.STONE_SKIN) && stoneSkinHp > 0;
  const stoneSkinHpPct = Math.min(100, (stoneSkinHp / MAGE.STONE_SKIN_HP) * 100);
  const arcaneShieldHp = unit.arcaneShieldHp ?? 0;
  const hasArcaneShield = arcaneShieldHp > 0 && unit.faction === Faction.PLAYER;
  const arcaneShieldRatio = Math.min(1, arcaneShieldHp / MAGE.ARCANE_SHIELD_MAX_HP);
  const showArcaneShieldBar = hasArcaneShield && (
    arcaneShieldHp < MAGE.ARCANE_SHIELD_MAX_HP ||
    unit.stats.currentHp < unit.stats.maxHp ||
    hasDebuff ||
    hasStoneSkin ||
    isLavaDraining
  );
  const holders = Object.values(useGameStore.getState().units)
    .filter((candidate) => candidate.faction === Faction.PLAYER && (candidate.arcaneShieldHp ?? 0) > 0)
    .map((candidate) => candidate.id)
    .sort();
  const shieldWaveDelayMs =
    arcaneShieldHp > 0
      ? Math.max(0, holders.indexOf(unit.id)) * ANIMATION.ARCANE_SHIELD_WAVE_STAGGER_MS
      : 0;
  const [shieldFx, shieldFxDelayMs] = useProtectiveLayerFx(
    arcaneShieldHp,
    shieldWaveDelayMs,
    (gained) => {
      const { x, y } = unit.position;
      useFloaterStore.getState().addFloater({
        value: gained,
        label: `🛡️ ${t('floater.arcaneShieldGain', { amount: gained })}`,
        x,
        y,
        isEnemy: false,
        floaterType: 'revive',
      });
    },
  );
  const [stoneSkinFx, stoneSkinFxDelayMs] = useProtectiveLayerFx(stoneSkinHp);

  const backgroundEffect = resolveUnitBackgroundEffect([
    ...(hasDeathless ? ['DEATHLESS'] : []),
    ...(hasActiveBerserk ? ['BERSERK'] : []),
    ...(magePath ? ['MAGE_AURA'] : []),
    ...(unit.tags.includes(UnitTag.EMBALMED) ? ['EMBALMED'] : []),
  ]);
  const mageAuraClass = backgroundEffect === 'MAGE_AURA' && magePath
    ? `unit--mage-${magePath.toLowerCase()}${(unit.concentrationCharges ?? 0) > 0 ? ' unit--mage-concentrated' : ''}`
    : null;

  const tagIcons = unit.tags
    .filter((tag) => tag !== UnitTag.CORRUPTION_BOUND || hasCorruptionBoundDebuff)
    .filter((tag) => tag !== UnitTag.BERSERK || isBerserkActive(unit))
    .map((tag) => TAG_INFO[tag]?.icon)
    .filter((icon): icon is string => !!icon);
  if (suppressionDisplayTag && TAG_INFO[suppressionDisplayTag]?.icon) {
    tagIcons.push(TAG_INFO[suppressionDisplayTag].icon!);
  }

  return (
    <div
      className={[
        'tile-unit',
        animClass,
        isEmberling && 'emberling-unit',
        hasDeathless && 'unit--deathless',
        isDeathlessFinalTurn && 'unit--deathless-final-turn',
        hasEmbalmed && 'unit--embalmed',
        hasActiveBerserk && 'unit--berserk',
        hasStoneSkin && 'unit--stone-skin',
        hasArcaneShield && 'unit--arcane-shield',
        shieldFx && `unit--layer-fx-${shieldFx}`,
        stoneSkinFx && `unit--layer-fx-${stoneSkinFx}`,
        mageAuraClass,
        isSelectedMage && mageCanCast && 'unit--mage-cast-ready',
        magePath && mageCastBudgetSpent && 'unit--mage-cast-spent',
      ].filter(Boolean).join(' ')}
      style={
        {
          ...animStyle,
          filter: isExhausted ? RENDER.UNIT_EXHAUSTED_FILTER : undefined,
          '--hit-shake-duration': `${ANIMATION.HIT_SHAKE_DURATION_MS}ms`,
          '--die-flash-duration': `${ANIMATION.DIE_FLASH_DURATION_MS}ms`,
          '--die-fade-duration': `${ANIMATION.DIE_FADE_DURATION_MS}ms`,
          '--brandmark-transform-duration': `${ANIMATION.BRANDMARK_TRANSFORM_MS}ms`,
          '--levelup-anim-duration': `${ANIMATION.LEVEL_UP_ANIM_DURATION_MS}ms`,
          ...(anim?.type === 'RISE' && { '--unit-rise-duration': `${ANIMATION.UNIT_RISE_MS}ms` }),
          '--levelup-scale-peak': ANIMATION.LEVEL_UP_SCALE_PEAK,
          '--levelup-scale-mid1': ANIMATION.LEVEL_UP_SCALE_MID1,
          '--levelup-scale-mid2': ANIMATION.LEVEL_UP_SCALE_MID2,
          '--levelup-brightness-peak': ANIMATION.LEVEL_UP_BRIGHTNESS_PEAK,
          '--levelup-brightness-mid1': ANIMATION.LEVEL_UP_BRIGHTNESS_MID1,
          '--levelup-brightness-mid2': ANIMATION.LEVEL_UP_BRIGHTNESS_MID2,
          '--levelup-glow-peak': `${ANIMATION.LEVEL_UP_GLOW_PEAK_PX}px`,
          '--levelup-glow-mid1': `${ANIMATION.LEVEL_UP_GLOW_MID1_PX}px`,
          '--levelup-glow-mid2': `${ANIMATION.LEVEL_UP_GLOW_MID2_PX}px`,
          '--levelup-glow-color': RENDER.COLORS.LEVEL_UP_GLOW,
          '--xpgain-anim-duration': `${ANIMATION.XP_GAIN_ANIM_DURATION_MS}ms`,
          '--crystal-activate-duration': `${ANIMATION.CRYSTAL_ACTIVATE_VFX_DURATION_MS}ms`,
          '--defect-flash-color': RENDER.COLORS.LAVA,
          '--arcane-shield-color': MAGIC_PATH_COLORS.ARCANE.primary,
          '--arcane-shield-glow': MAGIC_PATH_COLORS.ARCANE.glow,
          '--arcane-shield-ratio': arcaneShieldRatio,
          '--unit-sprite-size': `${unitEmojiSize}px`,
          '--unit-position-x': unit.position.x,
          '--unit-position-y': unit.position.y,
          '--deathless-pulse-duration': `${isDeathlessFinalTurn ? ANIMATION.DEATHLESS_FINAL_PULSE_CYCLE_MS : ANIMATION.DEATHLESS_PULSE_CYCLE_MS}ms`,
          '--deathless-color': MAGIC_PATH_COLORS.NECRO.primary,
          '--deathless-glow': MAGIC_PATH_COLORS.NECRO.glow,
          '--berserk-pulse-duration': `${ANIMATION.BERSERK_PULSE_CYCLE_MS}ms`,
          '--berserk-color': RENDER.COLORS.BERSERK,
          '--protective-layer-fx-duration': `${ANIMATION.PROTECTIVE_LAYER_FX_DURATION_MS}ms`,
          '--shield-fx-delay': `${shieldFxDelayMs}ms`,
          '--stone-skin-fx-delay': `${stoneSkinFxDelayMs}ms`,
          '--unit-hp-text-font-size': `${UI.UNIT_HP_TEXT_FONT_SIZE_PX}px`,
          '--lava-drain-duration': drain ? `${drain.durationMs}ms` : undefined,
        } as React.CSSProperties
      }
    >
      {showArcaneShieldBar && (
        <div className="arcane-shield-hp-bar-wrapper" title={t('hud.unitPanel.arcaneShield', { current: arcaneShieldHp, max: MAGE.ARCANE_SHIELD_MAX_HP })}>
          <div
            className={`arcane-shield-hp-bar-fill${isLavaDraining ? ' bar--lava-drain' : ''}`}
            style={showDrainFill ? undefined : { width: `${arcaneShieldRatio * 100}%` }}
          />
        </div>
      )}
      {(showArcaneShieldBar || unit.stats.currentHp < unit.stats.maxHp || hasDebuff || hasStoneSkin || isLavaDraining) && (
        <>
          {hasStoneSkin && (
            <div
              className="stone-skin-hp-bar-wrapper"
              title={t('tag.STONE_SKIN.label')}
              style={{ '--color-stone-skin': RENDER.COLORS.STONE_SKIN } as React.CSSProperties}
            >
              <div
                className={`stone-skin-hp-bar-fill${showDrainFill ? ' bar--lava-drain' : ''}`}
                style={showDrainFill ? undefined : { width: `${stoneSkinHpPct}%` }}
              />
            </div>
          )}
          <div
            className="hp-bar-wrapper"
            style={
              {
                '--color-hp-red': RENDER.COLORS.HP_RED,
                '--color-hp-green': RENDER.COLORS.HP_GREEN,
                ...(hasDebuff ? { outline: `2px solid ${RENDER.COLORS.DEBUFF_BORDER}` } : {}),
              } as React.CSSProperties
            }
          >
            <div
              className={`hp-bar-fill${showDrainFill ? ' bar--lava-drain' : ''}`}
              style={showDrainFill ? undefined : { width: `${hpPct}%` }}
            />
          </div>
          {(displayedHp < unit.stats.maxHp || isLavaDraining) && (
            <span className="unit-hp-text">{displayedHp}</span>
          )}
        </>
      )}
      {!usesNonXpProgression(unit.type) && UNIT_DEFINITIONS[unit.type]?.levelUp?.length > 0 && (
        <span className="unit-xp-text">{t('grid.unitXp', { xp: formatNumber(unit.xp) })}</span>
      )}
      <span className="unit-sprite-anchor">
        {showUnitImg ? (
          <img
            src={unitSpritePath}
            className="unit-main-img"
            width={unitEmojiSize}
            height={unitEmojiSize}
            alt=""
            onError={() => setUnitSpriteError(true)}
          />
        ) : (
          <MissingSprite size={unitEmojiSize} />
        )}
        {hasArcaneShield && <div className="arcane-shield-dome" aria-hidden="true" />}
        {shieldFx && (
          <div
            className={`protective-layer-fx protective-layer-fx--arcane protective-layer-fx--${shieldFx}`}
            style={{
              '--protective-layer-color': MAGIC_PATH_COLORS.ARCANE.primary,
              '--protective-layer-glow': MAGIC_PATH_COLORS.ARCANE.glow,
            } as React.CSSProperties}
            aria-hidden="true"
          >
            {shieldFx === 'break' &&
              Array.from({ length: ANIMATION.PROTECTIVE_LAYER_SHARD_COUNT }, (_, i) => (
                <span
                  key={i}
                  className="protective-layer-shard"
                  style={{ '--shard-angle': `${(360 / ANIMATION.PROTECTIVE_LAYER_SHARD_COUNT) * i}deg` } as React.CSSProperties}
                />
              ))}
          </div>
        )}
        {stoneSkinFx && (
          <div
            className={`protective-layer-fx protective-layer-fx--stone protective-layer-fx--${stoneSkinFx}`}
            style={{
              '--protective-layer-color': RENDER.COLORS.STONE_SKIN,
              '--protective-layer-glow': RENDER.COLORS.STONE_SKIN,
            } as React.CSSProperties}
            aria-hidden="true"
          >
            {stoneSkinFx === 'break' &&
              Array.from({ length: ANIMATION.PROTECTIVE_LAYER_SHARD_COUNT }, (_, i) => (
                <span
                  key={i}
                  className="protective-layer-shard"
                  style={{ '--shard-angle': `${(360 / ANIMATION.PROTECTIVE_LAYER_SHARD_COUNT) * i}deg` } as React.CSSProperties}
                />
              ))}
          </div>
        )}
      </span>
      {isEmberling && (
        <span className="emberling-hover-explosion" style={{ fontSize: `${Math.floor(unitEmojiSize * 0.5)}px` }}>
          💥
        </span>
      )}
      {anim?.type === 'DYING' && (
        <span className="unit-skull-emoji" style={{ fontSize: `${unitEmojiSize}px` }}>
          💀
        </span>
      )}
      {anim?.type === 'CRYSTAL_ACTIVATE' && <div className="tile-crystal-activate-overlay" />}
      {isStunned && (
        <span className="unit-stun-symbol">💫</span>
      )}
      {tagIcons.length > 0 && (
        <div className="unit-tag-icons">
          {tagIcons.map((icon, i) => (
            <span key={i} className="unit-tag-icon">{icon}</span>
          ))}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// CAPTURE INDICATOR LAYER
// ============================================================================

function CaptureIndicatorLayer({ tileSize }: { tileSize: number }) {
  const units = useGameStore((s) => s.units);
  const buildings = useGameStore((s) => s.buildings);
  const turn = useGameStore((s) => s.turn);

  const captureReadyPositions = useMemo(() => {
    const state = useGameStore.getState();
    const result: Array<{ key: string; x: number; y: number }> = [];
    for (const unit of Object.values(units)) {
      if (unit.faction !== Faction.PLAYER) continue;
      for (const building of Object.values(buildings)) {
        if (
          building.position.x === unit.position.x &&
          building.position.y === unit.position.y &&
          building.faction !== Faction.PLAYER
        ) {
          if (canUnitCapture(unit, state.turn) && canCapture(state, unit.id, building.id)) {
            result.push({ key: building.id, x: unit.position.x, y: unit.position.y });
          }
        }
      }
    }
    return result;
  }, [units, buildings, turn]);

  if (captureReadyPositions.length === 0) return null;

  return (
    <div className="capture-indicator-layer">
      {captureReadyPositions.map(({ key, x, y }) => (
        <div
          key={key}
          className="capture-indicator"
          style={
            {
              left: x * tileSize,
              top: y * tileSize,
              width: tileSize,
              '--capture-bounce-duration': `${UI.CAPTURE_INDICATOR_BOUNCE_DURATION_MS}ms`,
            } as React.CSSProperties
          }
        >
          <span className="capture-bubble">💬</span>
          <span className="capture-fire">🔥</span>
        </div>
      ))}
    </div>
  );
}

function BuildIndicatorLayer({ tileSize }: { tileSize: number }) {
  const units = useGameStore((s) => s.units);
  const grid = useGameStore((s) => s.grid);

  const buildReadyPositions = useMemo(() => {
    const state = useGameStore.getState();
    const result: Array<{ key: string; x: number; y: number }> = [];
    for (const unit of Object.values(units)) {
      if (unit.faction !== Faction.PLAYER) continue;
      if (!unit.tags.includes(UnitTag.BUILDANDCAPTURE)) continue;
      if (!canUnitConstruct(unit)) continue;
      const options = getConstructionOptionsForTile(state, unit.position);
      if (options.length > 0) {
        result.push({ key: unit.id, x: unit.position.x, y: unit.position.y });
      }
    }
    return result;
  }, [units, grid]);

  if (buildReadyPositions.length === 0) return null;

  return (
    <div className="build-indicator-layer">
      {buildReadyPositions.map(({ key, x, y }) => (
        <div
          key={key}
          className="build-indicator"
          style={
            {
              left: x * tileSize,
              top: y * tileSize,
              width: tileSize,
              '--capture-bounce-duration': `${UI.CAPTURE_INDICATOR_BOUNCE_DURATION_MS}ms`,
            } as React.CSSProperties
          }
        >
          <span className="capture-bubble">💬</span>
          <span className="build-hammer">🔨</span>
        </div>
      ))}
    </div>
  );
}

function LevelUpIndicatorLayer({ tileSize }: { tileSize: number }) {
  const units = useGameStore((s) => s.units);

  const levelUpReadyPositions = useMemo(() => {
    const result: Array<{ key: string; x: number; y: number }> = [];
    for (const unit of Object.values(units)) {
      if (unit.faction !== Faction.PLAYER) continue;
      if (getUnitTargetLevel(unit) > unit.level) {
        result.push({ key: unit.id, x: unit.position.x, y: unit.position.y });
      }
    }
    return result;
  }, [units]);

  if (levelUpReadyPositions.length === 0) return null;

  return (
    <div className="levelup-indicator-layer">
      {levelUpReadyPositions.map(({ key, x, y }) => (
        <div
          key={key}
          className="levelup-indicator"
          style={
            {
              left: x * tileSize,
              top: y * tileSize,
              width: tileSize,
              '--capture-bounce-duration': `${UI.CAPTURE_INDICATOR_BOUNCE_DURATION_MS}ms`,
            } as React.CSSProperties
          }
        >
          <span className="capture-bubble">💬</span>
          <span className="levelup-arrow">⬆️</span>
        </div>
      ))}
    </div>
  );
}

function DamageFloaterLayer({ tileSize }: { tileSize: number }) {
  const floaters = useFloaterStore((s) => s.floaters);

  return (
    <div
      className="floater-layer"
      style={
        {
          '--color-heal-floater': RENDER.COLORS.HEAL_FLOATER,
          '--color-levelup-floater': RENDER.COLORS.LEVEL_UP_FLOATER,
          '--color-xp-floater': RENDER.COLORS.XP_FLOATER,
          '--color-revive-floater': RENDER.COLORS.REVIVE_FLOATER,
          '--color-emberlevel-floater': RENDER.COLORS.EMBER_LEVEL_FLOATER,
          '--damage-floater-font-size': `${UI.DAMAGE_FLOATER_FONT_SIZE_PX}px`,
          '--levelup-floater-font-size': `${UI.LEVEL_UP_FLOATER_FONT_SIZE_PX}px`,
          '--xp-floater-font-size': `${UI.XP_FLOATER_FONT_SIZE_PX}px`,
          '--emberlevel-floater-font-size': `${UI.EMBER_LEVEL_FLOATER_FONT_SIZE_PX}px`,
          '--emberlevel-floater-pulse-ms': `${UI.EMBER_LEVEL_FLOATER_PULSE_MS}ms`,
        } as React.CSSProperties
      }
    >
      {floaters.map((floater) => {
        const colorClass =
          floater.floaterType === 'heal'
            ? 'floater-heal'
            : floater.floaterType === 'levelup'
              ? 'floater-levelup'
              : floater.floaterType === 'xp'
                ? 'floater-xp'
                : floater.floaterType === 'revive'
                  ? 'floater-revive'
                  : floater.floaterType === 'emberlevel'
                    ? 'floater-emberlevel'
                  : floater.isEnemy
                    ? 'floater-enemy'
                    : 'floater-player';
        const content =
          floater.label !== undefined
            ? floater.label
            : floater.floaterType === 'heal'
              ? `+${floater.value}`
              : floater.value;
        return (
          <div
            key={floater.id}
            className={`damage-floater ${colorClass}`}
            style={
              {
                left: floater.x * tileSize + tileSize / 2,
                top: floater.y * tileSize,
                '--float-duration': `${floater.durationMs ?? UI.DAMAGE_FLOAT_DURATION_MS}ms`,
                '--float-rise': `-${UI.DAMAGE_FLOAT_RISE_PX}px`,
              } as React.CSSProperties
            }
          >
            {content}
          </div>
        );
      })}
    </div>
  );
}

// ============================================================================
// PROJECTILE LAYER
// ============================================================================

function ProjectileLayer() {
  const projectiles = useCombatAnimationStore((s) => s.projectiles);

  return (
    <div className="projectile-layer">
      {projectiles.map((p) => (
        <ProjectileSprite key={p.id} projectile={p} />
      ))}
    </div>
  );
}

function ProjectileSprite({
  projectile,
}: {
  projectile: Projectile;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const removeProjectile = useCombatAnimationStore((s) => s.removeProjectile);
  const onDone = useCallback(() => removeProjectile(projectile.id), [removeProjectile, projectile.id]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    // Force the browser to apply the starting position before transitioning
    el.getBoundingClientRect();

    // Trigger transition to destination
    el.style.transform = `translate(${projectile.toPx.x}px, ${projectile.toPx.y}px) rotate(${projectile.rotationDeg}deg)`;
    el.style.opacity = '1';

    const timer = setTimeout(onDone, projectile.durationMs);
    return () => clearTimeout(timer);
  }, [projectile, onDone]);

  return (
    <span
      ref={ref}
      className="projectile-flight"
      style={
        {
          transform: `translate(${projectile.fromPx.x}px, ${projectile.fromPx.y}px) rotate(${projectile.rotationDeg}deg)`,
          transition: `transform ${projectile.durationMs}ms linear`,
          '--projectile-duration': `${projectile.durationMs}ms`,
        } as React.CSSProperties
      }
    >
      <span
        aria-hidden="true"
        className={`projectile-graphic projectile-graphic--${projectile.variant.toLowerCase().replace(/_/g, '-')}`}
      >
        <span className="projectile-trail" />
        <span className="projectile-core" />
        <span className="projectile-head" />
      </span>
    </span>
  );
}

// ============================================================================
// SHOCKWAVE LAYER
// ============================================================================

// ============================================================================
// SLIDE-KILL GHOST LAYER
// ============================================================================

/**
 * Renders ghost visuals for units that have been deleted from game state
 * while sliding into lethal terrain or dying beneath an advancing attacker.
 * In-place ghosts share the skull flash/fade but never slide or fall.
 */
function SlideKillGhostLayer({ tileSize }: { tileSize: number }) {
  const ghosts = useCombatAnimationStore((s) => s.slideKillGhosts);
  return (
    <div className="slide-kill-ghost-layer">
      {Array.from(ghosts.values()).map((ghost) => (
        <SlideKillGhostSprite key={ghost.id} ghost={ghost} tileSize={tileSize} />
      ))}
    </div>
  );
}

function SlideKillGhostSprite({ ghost, tileSize }: { ghost: SlideKillGhost; tileSize: number }) {
  const spritePath =
    ghost.faction === Faction.ENEMY && ENEMY_UNIT_SPRITE[ghost.unitType]
      ? ENEMY_UNIT_SPRITE[ghost.unitType]
      : ghost.faction === Faction.PLAYER && PLAYER_UNIT_SPRITE[ghost.unitType]
        ? PLAYER_UNIT_SPRITE[ghost.unitType]
        : UNIT_SPRITE[ghost.unitType];
  const showImg = typeof spritePath === 'string' && spritePath !== '';

  const tilePixelX = ghost.deathTileX * tileSize;
  const tilePixelY = ghost.deathTileY * tileSize;
  const phaseClass = `slide-kill-ghost--${ghost.phase}`;

  return (
    <div
      className={`slide-kill-ghost ${phaseClass}`}
      style={
        {
          width: tileSize,
          height: tileSize,
          transform: `translate(${tilePixelX}px, ${tilePixelY}px)`,
          '--slide-start-x': `${ghost.variant === 'dying-in-place' ? 0 : ghost.slideDx}px`,
          '--slide-start-y': `${ghost.variant === 'dying-in-place' ? 0 : ghost.slideDy}px`,
          '--slide-kill-slide-duration': `${ANIMATION.SLIDE_DURATION_MS}ms`,
          '--slide-kill-slide-pause': `${ANIMATION.SLIDE_PAUSE_MS}ms`,
          '--die-flash-duration': `${ANIMATION.DIE_FLASH_DURATION_MS}ms`,
          '--die-fade-duration': `${ANIMATION.DIE_FADE_DURATION_MS}ms`,
          '--slide-kill-fall-duration': `${ANIMATION.SLIDE_KILL_FALL_DURATION_MS}ms`,
        } as React.CSSProperties
      }
    >
      {/* sprite/emoji */}
      {showImg ? (
        <img
          src={spritePath as string}
          className="slide-kill-ghost__sprite"
          width={tileSize}
          height={tileSize}
          alt=""
        />
      ) : (
        <div className="slide-kill-ghost__sprite">
          <MissingSprite size={tileSize} />
        </div>
      )}
      {/* skull emoji, visible only during the dying phase */}
      {ghost.phase === 'dying' && (
        <span
          className="slide-kill-ghost__skull"
          style={{ fontSize: `${tileSize}px` }}
        >
          💀
        </span>
      )}
    </div>
  );
}

// ============================================================================

function ShockwaveLayer() {
  const shockwaves = useShockwaveStore((s) => s.shockwaves);
  const remove = useShockwaveStore((s) => s.removeShockwave);
  return (
    <div className="shockwave-layer">
      {shockwaves.map((sw) => (
        <div
          key={sw.id}
          className={`shockwave-ring${sw.variant ? ` shockwave-ring--${sw.variant}` : ''}`}
          style={{
            left: sw.cx,
            top: sw.cy,
            '--shockwave-duration': `${sw.durationMs}ms`,
            ...(sw.finalScale !== undefined ? { '--sw-final-scale': sw.finalScale } : {}),
          } as React.CSSProperties}
          onAnimationEnd={() => remove(sw.id)}
        />
      ))}
    </div>
  );
}

// ============================================================================
// LEASH LINE LAYER
// ============================================================================

interface LeashPair {
  magePos: { x: number; y: number };
  demonPos: { x: number; y: number };
  warn: boolean;
  burst?: boolean;
  tone?: ReturnType<typeof getMagePath>;
}

/** Renders a single leash SVG path group. Shared by selection-based and burst-VFX pairs. */
function LeashPathGroup({ pair, tileSize, index, filterId }: {
  pair: LeashPair;
  tileSize: number;
  index: number;
  filterId: string;
}) {
  const half = tileSize / 2;
  const mx = pair.magePos.x * tileSize + half;
  const my = pair.magePos.y * tileSize + half;
  const dx = pair.demonPos.x * tileSize + half;
  const dy = pair.demonPos.y * tileSize + half;

  const lx = dx - mx;
  const ly = dy - my;
  const len = Math.sqrt(lx * lx + ly * ly) || 1;
  const px = (-ly / len) * tileSize * 0.8;
  const py = (lx / len) * tileSize * 0.8;

  const cp1x = mx + lx / 3 + px;
  const cp1y = my + ly / 3 + py;
  const cp2x = mx + (lx * 2) / 3 - px;
  const cp2y = my + (ly * 2) / 3 - py;

  const d = `M ${mx},${my} C ${cp1x},${cp1y} ${cp2x},${cp2y} ${dx},${dy}`;
  const pathColors = pair.tone ? MAGIC_PATH_COLORS[pair.tone] : MAGIC_PATH_COLORS.EMBER;
  const color = pair.warn || pair.burst ? RENDER.COLORS.LEASH_WARN : pathColors.primary;
  const glowColor = pair.warn || pair.burst ? RENDER.COLORS.LEASH_WARN : pathColors.glow;
  let dashClass = 'leash-line-dash';
  if (pair.warn) dashClass += ' leash-line-warn-wiggle';
  else if (pair.burst) dashClass += ' leash-line-burst';

  return (
    <g key={index}>
      {/* glow backdrop */}
      <path
        d={d}
        stroke={glowColor}
        strokeWidth={pair.burst ? 14 : 8}
        fill="none"
        strokeLinecap="round"
        opacity={pair.burst ? 0.45 : 0.25}
        filter={`url(#${filterId})`}
      />
      {/* main line with dash animation */}
      <path
        d={d}
        stroke={color}
        strokeWidth={2.5}
        fill="none"
        strokeLinecap="round"
        strokeDasharray="8 5"
        className={dashClass}
        opacity={0.9}
      />
    </g>
  );
}

/**
 * Renders SVG curves connecting each leashed Ember Demon to its controlling Mage
 * when either unit is selected, AND always for leash-burst VFX pairs.
 * Provides "magic leash" visual feedback.
 */
function LeashLineLayer({ tileSize }: { tileSize: number }) {
  const selectedUnitId = useGameStore((s) => s.selectedUnitId);
  const state = useGameStore((s) => s);
  const units = state.units;
  const selectedUnit = selectedUnitId ? units[selectedUnitId] : undefined;
  const burstPairs = useCombatAnimationStore((s) => s.leashBurstPairs);

  const selectionPairs = useMemo<LeashPair[]>(() => {
    if (!selectedUnit) return [];
    const result: LeashPair[] = [];
    const shownAmplificationSegments = new Set<string>();

    let mage: typeof selectedUnit | undefined;
    let leashedUnits: (typeof selectedUnit)[] = [];

    if (isMageUnit(selectedUnit)) {
      mage = selectedUnit;
      leashedUnits = getLeashedUnitsForMage(units, selectedUnit.id);
      const amplifiedUnit = getAmplifiedUnitForMage(state, selectedUnit.id);
      if (amplifiedUnit) {
        shownAmplificationSegments.add(`${mage.id}:${amplifiedUnit.id}`);
        result.push({
          magePos: mage.position,
          demonPos: amplifiedUnit.position,
          warn: !isTileWithinEdgeCircleRange(
            mage.position.x, mage.position.y,
            amplifiedUnit.position.x,
            amplifiedUnit.position.y,
            mage.stats.attackRange,
          ),
          tone: getMagePath(mage),
        });
      }
    } else if (selectedUnit.tags.includes(UnitTag.LEASHED) && selectedUnit.controllerMageId) {
      mage = units[selectedUnit.controllerMageId];
      leashedUnits = [selectedUnit];
    } else if (selectedUnit.tags.includes(UnitTag.AMPLIFIED) && selectedUnit.amplifierMageId) {
      mage = units[selectedUnit.amplifierMageId];
      if (mage) {
        result.push({
          magePos: mage.position,
          demonPos: selectedUnit.position,
          warn: !isTileWithinEdgeCircleRange(
            mage.position.x, mage.position.y,
            selectedUnit.position.x,
            selectedUnit.position.y,
            mage.stats.attackRange,
          ),
          tone: getMagePath(mage),
        });
      }
    }

    if (!mage) return result;
    for (const leashedUnit of leashedUnits) {
      const anchor = getLeashAnchorSelection(state, leashedUnit);
      for (const segment of getLeashPathSegments(mage.position, leashedUnit.position, anchor)) {
        if (segment.kind === 'amplification' && anchor?.amplifiedUnit) {
          const segmentKey = `${mage.id}:${anchor.amplifiedUnit.id}`;
          if (shownAmplificationSegments.has(segmentKey)) continue;
          shownAmplificationSegments.add(segmentKey);
        }
        result.push({
          magePos: segment.from,
          demonPos: segment.to,
          warn: segment.warn,
          tone: getMagePath(mage),
        });
      }
    }
    return result;
  }, [selectedUnit, units, state]);

  // Build burst-VFX pairs, excluding any already shown by selection.
  const effectiveBurstPairs = useMemo<LeashPair[]>(() => {
    const selKeys = new Set(selectionPairs.map((p) => `${p.demonPos.x},${p.demonPos.y}`));
    return burstPairs
      .filter((bp) => !selKeys.has(`${bp.demonPos.x},${bp.demonPos.y}`))
      .map((bp) => ({
        magePos: bp.magePos,
        demonPos: bp.demonPos,
        warn: false,
        burst: true,
        tone: units[bp.mageId] ? getMagePath(units[bp.mageId]) : null,
      }));
  }, [burstPairs, selectionPairs, units]);

  if (selectionPairs.length === 0 && effectiveBurstPairs.length === 0) return null;

  return (
    <svg
      className="leash-line-layer"
      style={{ width: MAP.GRID_WIDTH * tileSize, height: MAP.GRID_HEIGHT * tileSize }}
    >
      {selectionPairs.map((pair, i) => (
        <LeashPathGroup key={`sel-${i}`} pair={pair} tileSize={tileSize} index={i} filterId="leash-blur" />
      ))}
      {effectiveBurstPairs.map((pair, i) => (
        <LeashPathGroup key={`burst-${i}`} pair={pair} tileSize={tileSize} index={i} filterId="leash-blur" />
      ))}
      <defs>
        <filter id="leash-blur" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="4" />
        </filter>
      </defs>
    </svg>
  );
}

// ============================================================================
// CRYSTAL TOWER CONNECTION LAYER
// ============================================================================

/**
 * Renders turquoise SVG curves between each selected Crystal Tower (or Crystal Chamber)
 * and all player-owned Crystal Chambers (or Crystal Towers) within the tower's attack range.
 * Visually communicates the attack bonus synergy.
 */
function CrystalTowerConnectionLayer({ tileSize }: { tileSize: number }) {
  const selectedBuildingId = useGameStore((s) => s.selectedBuildingId);
  const buildings = useGameStore((s) => s.buildings);
  const selectedBuilding = selectedBuildingId ? buildings[selectedBuildingId] : undefined;

  interface TowerChamberPair {
    towerPos: { x: number; y: number };
    chamberPos: { x: number; y: number };
  }

  const pairs = useMemo<TowerChamberPair[]>(() => {
    if (!selectedBuilding || selectedBuilding.faction !== Faction.PLAYER) return [];
    const result: TowerChamberPair[] = [];

    if (selectedBuilding.type === BuildingType.CRYSTAL_TOWER && selectedBuilding.combatStats) {
      const range = selectedBuilding.combatStats.attackRange;
      for (const b of Object.values(buildings)) {
        if (b.type === BuildingType.CRYSTAL_CHAMBER && b.faction === Faction.PLAYER) {
          if (isTileWithinEdgeCircleRange(
            selectedBuilding.position.x, selectedBuilding.position.y,
            b.position.x, b.position.y,
            range,
          )) {
            result.push({ towerPos: selectedBuilding.position, chamberPos: b.position });
          }
        }
      }
    } else if (selectedBuilding.type === BuildingType.CRYSTAL_CHAMBER) {
      // Also show connections when the chamber is selected — find any tower that has this chamber in range.
      for (const b of Object.values(buildings)) {
        if (b.type === BuildingType.CRYSTAL_TOWER && b.faction === Faction.PLAYER && b.combatStats) {
          const range = b.combatStats.attackRange;
          if (isTileWithinEdgeCircleRange(
            b.position.x, b.position.y,
            selectedBuilding.position.x, selectedBuilding.position.y,
            range,
          )) {
            result.push({ towerPos: b.position, chamberPos: selectedBuilding.position });
          }
        }
      }
    }

    return result;
  }, [selectedBuilding, buildings]);

  if (pairs.length === 0) return null;

  const half = tileSize / 2;
  const color = '#00ddc0';

  return (
    <svg
      className="leash-line-layer crystal-tower-connection-layer"
      style={{ width: MAP.GRID_WIDTH * tileSize, height: MAP.GRID_HEIGHT * tileSize }}
    >
      {pairs.map((pair, i) => {
        const tx = pair.towerPos.x * tileSize + half;
        const ty = pair.towerPos.y * tileSize + half;
        const cx = pair.chamberPos.x * tileSize + half;
        const cy = pair.chamberPos.y * tileSize + half;

        const lx = cx - tx;
        const ly = cy - ty;
        const len = Math.sqrt(lx * lx + ly * ly) || 1;
        const px = (-ly / len) * tileSize * 0.6;
        const py = (lx / len) * tileSize * 0.6;

        const cp1x = tx + lx / 3 + px;
        const cp1y = ty + ly / 3 + py;
        const cp2x = tx + (lx * 2) / 3 - px;
        const cp2y = ty + (ly * 2) / 3 - py;

        const d = `M ${tx},${ty} C ${cp1x},${cp1y} ${cp2x},${cp2y} ${cx},${cy}`;

        return (
          <g key={i}>
            {/* glow backdrop */}
            <path
              d={d}
              stroke={color}
              strokeWidth={8}
              fill="none"
              strokeLinecap="round"
              opacity={0.25}
              filter="url(#tower-chamber-blur)"
            />
            {/* main line with dash animation */}
            <path
              d={d}
              stroke={color}
              strokeWidth={2.5}
              fill="none"
              strokeLinecap="round"
              strokeDasharray="8 5"
              className="tower-chamber-line-dash"
              opacity={0.9}
            />
          </g>
        );
      })}
      <defs>
        <filter id="tower-chamber-blur" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="4" />
        </filter>
      </defs>
    </svg>
  );
}

// ============================================================================
// CHARCOAL KILN ↔ MINE CONNECTION LAYER
// ============================================================================

/**
 * Renders player-blue connection lines between the selected building and every
 * building it connects to via the Charcoal Kiln bonus:
 *  - Kiln selected  → lines to every in-range player MINE
 *  - Mine selected  → lines to every in-range player Charcoal Kiln
 *
 * Mirrors the CrystalTowerConnectionLayer pattern; uses a distinct color
 * (#1a9fff — player-blue) to distinguish it from the teal tower lines.
 */
function CharcoalKilnConnectionLayer({ tileSize }: { tileSize: number }) {
  const selectedBuildingId = useGameStore((s) => s.selectedBuildingId);
  const buildings = useGameStore((s) => s.buildings);
  const selectedBuilding = selectedBuildingId ? buildings[selectedBuildingId] : undefined;

  interface KilnMinePair {
    kilnPos: { x: number; y: number };
    minePos: { x: number; y: number };
  }

  const pairs = useMemo<KilnMinePair[]>(() => {
    if (!selectedBuilding || selectedBuilding.faction !== Faction.PLAYER) return [];
    const result: KilnMinePair[] = [];

    if (selectedBuilding.type === BuildingType.CHARCOAL_KILN) {
      // Kiln selected — draw lines to every in-range player MINE or DEEP_MINE.
      for (const b of Object.values(buildings)) {
        if (
          (b.type === BuildingType.MINE || b.type === BuildingType.DEEP_MINE) &&
          b.faction === Faction.PLAYER &&
          isTileWithinEdgeCircleRange(
            selectedBuilding.position.x, selectedBuilding.position.y,
            b.position.x, b.position.y,
            RESOURCES.CHARCOAL_KILN_RADIUS,
          )
        ) {
          result.push({ kilnPos: selectedBuilding.position, minePos: b.position });
        }
      }
    } else if (selectedBuilding.type === BuildingType.MINE || selectedBuilding.type === BuildingType.DEEP_MINE) {
      // Mine or Deep Mine selected — draw lines to every in-range player Charcoal Kiln.
      for (const b of Object.values(buildings)) {
        if (
          b.type === BuildingType.CHARCOAL_KILN &&
          b.faction === Faction.PLAYER &&
          isTileWithinEdgeCircleRange(
            b.position.x, b.position.y,
            selectedBuilding.position.x, selectedBuilding.position.y,
            RESOURCES.CHARCOAL_KILN_RADIUS,
          )
        ) {
          result.push({ kilnPos: b.position, minePos: selectedBuilding.position });
        }
      }
    }

    return result;
  }, [selectedBuilding, buildings]);

  if (pairs.length === 0) return null;

  const half = tileSize / 2;
  // Player-blue connection colour — distinct from the teal crystal-tower lines.
  const color = '#1a9fff';

  return (
    <svg
      className="leash-line-layer charcoal-kiln-connection-layer"
      style={{ width: MAP.GRID_WIDTH * tileSize, height: MAP.GRID_HEIGHT * tileSize }}
    >
      {pairs.map((pair, i) => {
        const kx = pair.kilnPos.x * tileSize + half;
        const ky = pair.kilnPos.y * tileSize + half;
        const mx = pair.minePos.x * tileSize + half;
        const my = pair.minePos.y * tileSize + half;

        const lx = mx - kx;
        const ly = my - ky;
        const len = Math.sqrt(lx * lx + ly * ly) || 1;
        const px = (-ly / len) * tileSize * 0.6;
        const py = (lx / len) * tileSize * 0.6;

        const cp1x = kx + lx / 3 + px;
        const cp1y = ky + ly / 3 + py;
        const cp2x = kx + (lx * 2) / 3 - px;
        const cp2y = ky + (ly * 2) / 3 - py;

        const d = `M ${kx},${ky} C ${cp1x},${cp1y} ${cp2x},${cp2y} ${mx},${my}`;

        return (
          <g key={i}>
            {/* glow backdrop */}
            <path
              d={d}
              stroke={color}
              strokeWidth={8}
              fill="none"
              strokeLinecap="round"
              opacity={0.25}
              filter="url(#kiln-mine-blur)"
            />
            {/* main line with dash animation */}
            <path
              d={d}
              stroke={color}
              strokeWidth={2.5}
              fill="none"
              strokeLinecap="round"
              strokeDasharray="8 5"
              className="kiln-mine-line-dash"
              opacity={0.9}
            />
          </g>
        );
      })}
      <defs>
        <filter id="kiln-mine-blur" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="4" />
        </filter>
      </defs>
    </svg>
  );
}

function LumberMillConnectionLayer({ tileSize }: { tileSize: number }) {
  const selectedBuildingId = useGameStore((s) => s.selectedBuildingId);
  const buildings = useGameStore((s) => s.buildings);
  const gameState = useGameStore((s) => s);
  const selectedBuilding = selectedBuildingId ? buildings[selectedBuildingId] : undefined;

  const pairs = useMemo(() => {
    if (!selectedBuilding || selectedBuilding.faction !== Faction.PLAYER) return [];
    const result: Array<{ millPos: { x: number; y: number }; woodcutterPos: { x: number; y: number } }> = [];
    if (selectedBuilding.type === BuildingType.LUMBER_MILL) {
      for (const woodcutter of Object.values(buildings)) {
        if (isLumberMillWoodcutterPairEligible(gameState, selectedBuilding, woodcutter)) {
          result.push({ millPos: selectedBuilding.position, woodcutterPos: woodcutter.position });
        }
      }
    } else if (selectedBuilding.type === BuildingType.WOODCUTTER) {
      for (const mill of Object.values(buildings)) {
        if (isLumberMillWoodcutterPairEligible(gameState, mill, selectedBuilding)) {
          result.push({ millPos: mill.position, woodcutterPos: selectedBuilding.position });
        }
      }
    }
    return result;
  }, [selectedBuilding, buildings, gameState]);

  if (pairs.length === 0) return null;

  const half = tileSize / 2;
  const color = '#1a9fff';
  return (
    <svg
      className="leash-line-layer lumber-mill-connection-layer"
      style={{ width: MAP.GRID_WIDTH * tileSize, height: MAP.GRID_HEIGHT * tileSize }}
    >
      {pairs.map((pair, i) => {
        const mx = pair.millPos.x * tileSize + half;
        const my = pair.millPos.y * tileSize + half;
        const wx = pair.woodcutterPos.x * tileSize + half;
        const wy = pair.woodcutterPos.y * tileSize + half;
        const dx = wx - mx;
        const dy = wy - my;
        const len = Math.sqrt(dx * dx + dy * dy) || 1;
        const px = (-dy / len) * tileSize * 0.6;
        const py = (dx / len) * tileSize * 0.6;
        const cp1x = mx + dx / 3 + px;
        const cp1y = my + dy / 3 + py;
        const cp2x = mx + (dx * 2) / 3 - px;
        const cp2y = my + (dy * 2) / 3 - py;
        const d = `M ${mx},${my} C ${cp1x},${cp1y} ${cp2x},${cp2y} ${wx},${wy}`;

        return (
          <g key={i}>
            <path
              d={d}
              stroke={color}
              strokeWidth={8}
              fill="none"
              strokeLinecap="round"
              opacity={0.25}
            />
            <path
              d={d}
              stroke={color}
              strokeWidth={2.5}
              fill="none"
              strokeLinecap="round"
              strokeDasharray="8 5"
              className="kiln-mine-line-dash"
              opacity={0.9}
            />
          </g>
        );
      })}
    </svg>
  );
}

// ============================================================================
// CLEAVE VFX LAYER
// ============================================================================

function CleaveVfxLayer({ tileSize }: { tileSize: number }) {
  const cleaveVfxList = useCombatAnimationStore((s) => s.cleaveVfxList);
  // The ring element has 0×0 size with a box-shadow spread of 3px.
  // To visually expand to CLEAVE_VFX_RADIUS_TILES tile widths the scale must equal
  // (CLEAVE_VFX_RADIUS_TILES * tileSize) / 3. The constant is in config/animation.ts.
  const finalScale = Math.round((ANIMATION.CLEAVE_VFX_RADIUS_TILES * tileSize) / 3);
  return (
    <div className="cleave-vfx-layer">
      {cleaveVfxList.map((vfx: CleaveVfx) => (
        <div
          key={vfx.id}
          className="cleave-vfx-ring"
          style={{
            left: vfx.cx * tileSize + tileSize / 2,
            top: vfx.cy * tileSize + tileSize / 2,
            '--cleave-final-scale': finalScale,
            '--cleave-duration': `${vfx.durationMs}ms`,
          } as React.CSSProperties}
        />
      ))}
    </div>
  );
}

// ============================================================================
// TILE VFX LAYER — generic semantic tile-anchored VFX (one variant per CSS class)
// ============================================================================

function TileVfxLayer({ tileSize }: { tileSize: number }) {
  const tileVfx = useCombatAnimationStore((s) => s.tileVfx);
  const removeTileVfx = useCombatAnimationStore((s) => s.removeTileVfx);
  const grid = useGameStore((s) => s.grid);

  useEffect(() => {
    for (const vfx of tileVfx) {
      if (!grid[vfx.y]?.[vfx.x]?.isRevealed) removeTileVfx(vfx.id);
    }
  }, [tileVfx, grid, removeTileVfx]);

  return (
    <div className="tile-vfx-layer">
      {tileVfx.filter((vfx) => grid[vfx.y]?.[vfx.x]?.isRevealed).map((vfx: TileVfx) => {
        const isQorkDeathBurst = vfx.variant === 'QORK_DEATH_BURST';
        const isEngulf = vfx.variant === 'ENGULF';
        const footprintSize = isQorkDeathBurst ? tileSize * 3 : tileSize;
        const footprintOffset = isQorkDeathBurst ? tileSize : 0;
        const toneClass = vfx.tone ? ` tile-vfx--tone-${vfx.tone.toLowerCase()}` : '';
        const removeAfterAnimation = (event: React.AnimationEvent<HTMLDivElement>) => {
          if (!isEngulf || event.animationName === 'engulfBurnout' || event.animationName === 'engulfBurnoutReduced') {
            removeTileVfx(vfx.id);
          }
        };
        return (
          <div
            key={vfx.id}
            className={`tile-vfx tile-vfx--${vfx.variant.toLowerCase().replace(/_/g, '-')}${toneClass}`}
            style={{
              left: vfx.x * tileSize - footprintOffset,
              top: vfx.y * tileSize - footprintOffset,
              width: footprintSize,
              height: footprintSize,
              '--tile-vfx-duration': `${vfx.durationMs}ms`,
              '--tile-vfx-delay': `${vfx.delayMs ?? 0}ms`,
              '--engulf-ms': `${ANIMATION.LAVA_ENGULF_MS}ms`,
              '--burnout-ms': `${ANIMATION.LAVA_BURNOUT_MS}ms`,
              '--engulf-size': `${tileSize}px`,
              '--engulf-spark-count': ANIMATION.LAVA_ENGULF_SPARK_COUNT,
              '--levelup-gold': RENDER.COLORS.LEVEL_UP_FLOATER,
              '--levelup-glow': RENDER.COLORS.LEVEL_UP_GLOW,
            } as React.CSSProperties}
            onAnimationEnd={isEngulf ? undefined : removeAfterAnimation}
          >
            {vfx.variant === 'ENEMY_LEVEL_UP' && (
              <>
                <svg className="enemy-level-ring" viewBox="0 0 100 100" aria-hidden="true">
                  <polygon points="50,8 80,20 92,50 80,80 50,92 20,80 8,50 20,20" />
                </svg>
                <div className="enemy-level-sparks" aria-hidden="true" />
              </>
            )}
            {isEngulf && (
              <>
                <div
                  className={`engulf-fire${vfx.maskSrc ? ' engulf-fire--masked' : ''}`}
                  style={vfx.maskSrc ? {
                    maskImage: `url("${vfx.maskSrc}")`,
                    WebkitMaskImage: `url("${vfx.maskSrc}")`,
                  } : undefined}
                  onAnimationEnd={removeAfterAnimation}
                >
                  <div className="engulf-char" />
                  <div className="engulf-fire-shadow" />
                  <div className="engulf-fire-primary" />
                  <div className="engulf-fire-core" />
                </div>
                <div className="engulf-sparks" aria-hidden="true">
                  {Array.from({ length: ANIMATION.LAVA_ENGULF_SPARK_COUNT }, (_, index) => (
                    <span
                      key={index}
                      style={{
                        '--spark-delay': `${index * ANIMATION.LAVA_ENGULF_SPARK_STAGGER_MS}ms`,
                        '--spark-index': index,
                      } as React.CSSProperties}
                    />
                  ))}
                </div>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ============================================================================
// LINE VFX LAYER — generic semantic SVG line VFX (one variant per CSS class)
// ============================================================================

function LineVfxLayer({ tileSize }: { tileSize: number }) {
  const lineVfx = useCombatAnimationStore((s) => s.lineVfx);
  const removeLineVfx = useCombatAnimationStore((s) => s.removeLineVfx);
  // Coordinate space: unscaled local pixels, same as ProjectileLayer and
  // LeashLineLayer. The layer lives inside the CSS-scaled grid-container,
  // so positions are not multiplied by zoom.
  return (
    <svg
      className="line-vfx-layer"
      style={{ width: MAP.GRID_WIDTH * tileSize, height: MAP.GRID_HEIGHT * tileSize }}
    >
      {lineVfx.map((vfx: LineVfx) => {
        const toneClass = vfx.tone ? ` line-vfx--tone-${vfx.tone.toLowerCase()}` : '';
        const concentrationClass = vfx.concentrated ? ' line-vfx--concentrated' : '';
        const style = {
          '--line-vfx-duration': `${vfx.durationMs}ms`,
          '--line-vfx-delay': `${vfx.delayMs ?? 0}ms`,
          ...(vfx.concentrated
            ? { '--concentrated-line-width': `${ANIMATION.CONCENTRATION_CAST_LINE_WIDTH}px` }
            : {}),
        } as React.CSSProperties;
        if (vfx.variant === 'SOUL_WISP') {
          const { mainPath, strandPaths } = createSoulWispPaths(vfx.fromPx, vfx.toPx, tileSize);
          return (
            <g key={vfx.id} style={style}>
              <path className={`line-vfx line-vfx--soul-wisp${toneClass}`} d={mainPath} pathLength={1} onAnimationEnd={() => removeLineVfx(vfx.id)} />
              {strandPaths.map((path, index) => (
                <path key={index} className={`line-vfx line-vfx--soul-wisp-strand${toneClass}`} d={path} pathLength={1} />
              ))}
            </g>
          );
        }
        if (vfx.variant === 'RESONANCE_WAVE') {
          const { mainPath, branchPaths } = createResonanceLightningPaths(
            vfx.fromPx,
            vfx.toPx,
            tileSize,
          );
          return (
            <g key={vfx.id} style={style}>
              <path
                className={`line-vfx line-vfx--resonance-wave${toneClass}`}
                d={mainPath}
                pathLength={1}
                onAnimationEnd={() => removeLineVfx(vfx.id)}
              />
              <path
                className={`line-vfx line-vfx--resonance-core${toneClass}`}
                d={mainPath}
                pathLength={1}
              />
              {branchPaths.map((path, index) => (
                <path
                  key={`${vfx.id}-fork-${index}`}
                  className={`line-vfx line-vfx--resonance-branch${toneClass}`}
                  d={path}
                  pathLength={1}
                />
              ))}
            </g>
          );
        }
        if (vfx.variant === 'LANCER_THRUST') {
          const lineProps = {
            x1: vfx.fromPx.x,
            y1: vfx.fromPx.y,
            x2: vfx.toPx.x,
            y2: vfx.toPx.y,
            pathLength: 1,
          };
          return (
            <g key={vfx.id} style={style}>
              <line
                {...lineProps}
                className={`line-vfx line-vfx--lancer-thrust${toneClass}`}
                onAnimationEnd={() => removeLineVfx(vfx.id)}
              />
              <line
                {...lineProps}
                className={`line-vfx line-vfx--lancer-thrust-core${toneClass}`}
              />
            </g>
          );
        }
        return (
          <line
            key={vfx.id}
            className={`line-vfx line-vfx--${vfx.variant.toLowerCase().replace(/_/g, '-')}${toneClass}${concentrationClass}`}
            x1={vfx.fromPx.x}
            y1={vfx.fromPx.y}
            x2={vfx.toPx.x}
            y2={vfx.toPx.y}
            pathLength={vfx.variant === 'FIRE_SPIT' ? 1 : undefined}
            style={style}
            onAnimationEnd={() => removeLineVfx(vfx.id)}
          />
        );
      })}
    </svg>
  );
}
