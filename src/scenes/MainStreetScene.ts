import type { MainStreetState, MainStreetCampaignProgress } from '../MainStreetState';
import type { LogFilter } from '../MainStreetStateTypes';
import type { DifficultyName } from '../MainStreetDifficulty';
import type { BusinessCard } from '../MainStreetCards';
import {
  CardGameScene,
  TooltipManager,
} from '@ui';
import type { SelectionController, SingleSelectionManager } from '@ui';
import { SaveLoadStore, CheckpointManager } from '@core-engine';
import { UndoRedoManager } from '@core-engine';
import type { DragDropManager } from '@ui';
import type { MainStreetSerializedState, PendingApplicant } from '../MainStreetState';
import { setStreetGridLattice } from '../MainStreetState';
import { hireStaffApplicant, declineStaffApplicant } from '../MainStreetEngine';
import { isAutoAdvanceTurnEnabled, setAutoAdvanceTurnEnabled } from '../MainStreetPrefs';
import { MainStreetRenderer } from './MainStreetRenderer';
import { MainStreetAnimator } from './MainStreetAnimator';
import { MainStreetTurnController } from './MainStreetTurnController';
import { canHumanSeatAct } from './MainStreetTurnControllerCompetitive';
import { runPostActionOutOfActionsHook } from './MainStreetOutOfActions';
import { MainStreetOverlayContent } from './MainStreetOverlayContent';
import { MainStreetInputManager } from './MainStreetInputManager';
import { MainStreetSvgTextureManager } from './MainStreetSvgTextureManager';
import { MainStreetPedestrians } from './MainStreetPedestrians';
import { MainStreetLifecycleManager } from './MainStreetLifecycleManager';
import { MainStreetTutorialHints } from './MainStreetTutorialHints';
import type { ContainerClip } from '@ui/ContainerClip';
import { ContextMenuSceneController } from '@ui';
import type { ContextMenuTarget } from '../MainStreetContextMenu';
import {
  type SceneLayout,
  STREET_ROWS,
} from './MainStreetConstants';
import {
  type StreetCameraState,
  type StreetLatticeDims,
  clampStreetCamera,
  clampZoomLevel,
  defaultStreetCamera,
  localToScreen,
  panStreetCamera,
  screenToLocal,
  visibleMapSlots,
  zoomInLevel,
  zoomOutLevel,
} from '../MainStreetMapView';
import { buildMainStreetDebugTools } from '../debug/MainStreetDebugTools';

type UIPhase =
  | 'idle'               // Waiting for WeekStart
  | 'market'             // Player can buy or end turn
  | 'placing-business'   // Player selected a business card, picking a slot
  | 'placing-from-hand'  // Player bought a card to hand, click a slot to place it
  | 'moving-staff'       // Player picked a staff member to relocate, click a destination (MS-0MUOSULQ700186PP)
  | 'event-selected'     // Player selected a held event card: Play / Discard (CG-0MUEQ1BF000770B3)
  | 'animating'          // Brief pause for feedback
  | 'game-over'          // Final overlay
  | 'applicant'          // Staff applicant overlay: Hire / Decline (CG-0MSTOATDU006UGAX)
  ;

export class MainStreetScene extends CardGameScene {
  /**
   * Dev-gated debug-tools override: the Main-Street-only Market Card Cheat
   * is injected alongside the base tools. The entire factory-call branch is
   * guarded by `import.meta.env.DEV` so Vite's `define` replacement removes
   * it from the production chunk (same pattern CardGameScene uses for its
   * own default tools). Other games don't call this branch.
   */
  protected override initSettingsPanel(
    difficultyNames?: readonly string[],
    defaultDifficulty?: string,
    hasTooltips?: boolean,
    skillRating?: import('@ui/SettingsPanel').SkillRatingConfig,
    debugTools?: import('@ui/debug/DebugToolsRegistry').DebugToolsEntry[],
  ): void {
    // Escape cancels an in-progress hand-card targeting phase before it opens
    // the settings panel (CG-0MT3IYSRL001VVUP).
    const vetoToggle = () => this.settingsToggleAllowed();
    // Game-supplied Auto advance turn toggle (MS-0MW3O2OR2005QGPH): the
    // engine stays game-agnostic and renders the entry through the generic
    // `extraToggles` hook; Main Street owns the label and the persisted
    // preference backing it.
    const autoAdvanceToggle: import('@ui/SettingsPanel').ExtraToggleConfig = {
      label: 'Auto advance turn',
      get: () => isAutoAdvanceTurnEnabled(),
      set: (value: boolean) => setAutoAdvanceTurnEnabled(value),
    };
    if (debugTools !== undefined) {
      super.initSettingsPanel(difficultyNames, defaultDifficulty, hasTooltips, skillRating, debugTools, vetoToggle, [autoAdvanceToggle]);
      return;
    }
    if (import.meta.env.DEV) {
      super.initSettingsPanel(difficultyNames, defaultDifficulty, hasTooltips, skillRating, buildMainStreetDebugTools(true, this.soundManager), vetoToggle, [autoAdvanceToggle]);
      return;
    }
    super.initSettingsPanel(difficultyNames, defaultDifficulty, hasTooltips, skillRating, debugTools, vetoToggle, [autoAdvanceToggle]);
  }

  /**
   * Whether the settings-panel toggle key may act.
   *
   * While a hand-card targeting phase is active, Escape is reserved for
   * cancelling that targeting (CG-0MT3IYSRL001VVUP); otherwise Escape toggles
   * the settings panel as usual. The panel can always be closed with Escape.
   */
  private settingsToggleAllowed(): boolean {
    if (this.settingsPanel?.isOpen) return true;
    return !(this.msTurnController?.hasPendingTargeting?.() ?? false);
  }
  public tooltipManager?: TooltipManager;
  /**
   * Right-click context menu owner (MS-0MX5AGGUI0080HVB + MS-0MX5AGHG7002E19K):
   * canvas-scoped native-menu suppression, the DOM overlay view, dismissal
   * bookkeeping and the event-time request retention. Created next to the
   * tooltip manager, `dismiss()`ed from every `refreshAll` and destroyed on
   * scene shutdown.
   */
  public contextMenuController?: ContextMenuSceneController<ContextMenuTarget>;
  /**
   * The event-time target the open menu was built from
   * (MS-0MX5AGI2W004EJ4H): `showCardContextMenuAt` mirrors it here so the
   * controller's action handler can hand the same target to
   * `dispatchContextMenuAction` without reading the controller's private
   * request. Overwritten on every open; a stale value is unreachable because
   * the engine only offers actions from a menu it just painted.
   */
  public lastContextMenuTarget?: ContextMenuTarget;
  public msRenderer!: MainStreetRenderer;
  public msAnimator!: MainStreetAnimator;
  public msTurnController!: MainStreetTurnController;
  public msOverlayManager!: MainStreetOverlayContent;
  public msInputManager!: MainStreetInputManager;
  public msSvgTextureManager!: MainStreetSvgTextureManager;
  public msPedestrians!: MainStreetPedestrians;
  public msLifecycleManager!: MainStreetLifecycleManager;
  public tutorialOverlay?: MainStreetTutorialHints;
  // Game state
  public state!: MainStreetState;
  public uiPhase: UIPhase = 'idle';

  /**
   * Once-per-turn latch for the post-action out-of-actions trigger
   * (MS-0MW3O2NBM001CLKW): set the first time the trigger fires in a turn,
   * reset at turn start (`startTurnPhase`). Guarantees the trigger fires at
   * most once per turn — no double advance, no re-entrant end-turn.
   */
  public outOfActionsLatchFired = false;

  // Campaign / meta-progression
  public campaign: MainStreetCampaignProgress | null = null;
  public saveStore: SaveLoadStore | null = null;

  // Checkpoint (auto-save/resume after each turn)
  public checkpointManager!: CheckpointManager<MainStreetState, MainStreetSerializedState>;

  // Selected difficulty (persisted across replays)
  public selectedDifficulty: DifficultyName = 'Medium';

  /**
   * When true, the day-banner at boot is deferred until the player commits
   * to playing by confirming a game mode (the selector presented after the
   * tutorial offer), or until no selector is due. The tutorial and
   * checkpoint-resume paths clear it without firing. Cleared after it fires
   * exactly once.
   */
  public deferredWeekBanner = false;

  /**
   * Plays the deferred day-banner animation if one is pending.
   * Clears the `deferredWeekBanner` flag so it fires at most once.
   * Safe to call when no banner is pending (no-op).
   */
  public playDeferredWeekBanner(): void {
    if (!this.deferredWeekBanner) return;
    this.deferredWeekBanner = false;
    try { this.msAnimator?.animateWeekBanner({ turn: this.state?.turn ?? 1, week: this.state?.week ?? 1, year: this.state?.year ?? 1 }); } catch (_) { /* presentation-only */ }
  }

  // Pending selection for placing a business
  public pendingBusinessCard: BusinessCard | null = null;
  public pendingBusinessSourceIndex: number | null = null;

  // Pending hand card for placing from hand (index into state.hand)
  public pendingHandIndex: number | null = null;

  /**
   * Staff member selected for relocation (MS-0MUOSULQ700186PP AC2). Set when
   * the player clicks [ Move staff ] in the Manage-Card dialog; the next
   * matching business click completes the move via `moveStaffCommand`.
   */
  public pendingStaffMoveId: string | null = null;

  // True when the pending hand card was just moved from the market this turn
  // (same-week move+place composite = 1 action). False when the card was
  // already in hand (placing then costs a second action).
  public pendingHandJustMoved: boolean = false;

  // ID of the hand card most recently moved from the market this turn
  // (CG-0MSXIQIPJ000NDTL). The card rests unselected in the hand; when the
  // player clicks it, pendingHandJustMoved is derived from this ID so placing
  // the just-moved card stays free (same-week move+place = 1 action) while any
  // other held card still costs an action. Cleared on placement, cancel, new
  // day, or undo.
  public justMovedHandCardId: string | null = null;

  /**
   * Pending staff applicant for the current day (CG-0MSTOATDU006UGAX).
   * Mirrored from `state.pendingApplicant` at startup / day-start for the
   * scene's uiPhase decision. Null when no applicant is present.
   */
  public pendingApplicant: PendingApplicant | null = null;

  /**
   * The applicant overlay container rendered by MainStreetRenderer.refreshApplicant.
   * Created lazily on first applicant presentation, cleaned up when the phase ends.
   */
  public applicantOverlayContainer: Phaser.GameObjects.Container | null = null;

  /**
   * Id of the applicant card currently rendered in `applicantOverlayContainer`.
   * `refreshApplicant()` renders each applicant exactly once, so a repeated
   * `refreshAll()` never rebuilds the card face or replays the walk-on tween
   * (CG-0MSTOATDU006UGAX).
   */
  public applicantRenderedId: string | null = null;

  /**
   * True while a hire/decline walk tween is playing. `refreshApplicant()`
   * leaves the overlay untouched during the animation so the tween's target
   * is never destroyed mid-flight (CG-0MSTOATDU006UGAX).
   */
  public applicantAnimating = false;

  // Computed responsive layout metrics
  public layout!: SceneLayout;

  // ── Street-map camera (CG-0MTH9OVMC001V44E) ──────────────
  //
  // The street board is viewed through a map-style camera: zoom level 1 is the
  // legacy framing (scale 1, identity transform) and each level up zooms the
  // map out to reveal neighbouring street cells. Zoom/pan is always available
  // — never gated by milestones, turns, or resources.
  //
  // The camera is scene-owned (not part of `state`) because it is a pure view
  // concern: gameplay, adjacency, and save/load stay camera-independent. The
  // serialization slice of this epic can persist it via
  // `getStreetCameraForTest()` / `setStreetCameraState()`.
  public streetCamera: StreetCameraState = { zoomLevel: 1, focusX: 0, focusY: 0 };
  /** True once the camera has been seeded from the computed layout. */
  private streetCameraReady = false;
  /**
   * Displayed street lattice, in street cells. A 1×1 lattice (the default and
   * the shipping board) renders exactly the pre-camera 10-slot street. Larger
   * lattices reveal neighbouring streets as view-only cells; making them
   * playable is the viewport-rendering slice of the same epic.
   */
  public streetViewLattice: StreetLatticeDims = { cols: 1, rows: 1 };
  /**
   * Playable street lattice, in street cells. Defaults to 1×1 (the shipping
   * board). `setStreetPlayableLattice()` grows the playable grid (re-indexing
   * the state by world position, `setStreetGridLattice`) so revealed
   * neighbouring streets become placeable (CG-0MTH9OW0H0005VKE).
   */
  public streetPlayableLattice: StreetLatticeDims = { cols: 1, rows: 1 };
  /** Mask graphics clipping the street map to its viewport band. */
  public streetMapMaskGraphics: Phaser.GameObjects.Graphics | null = null;
  /**
   * Renderer-aware clip for the street map viewport band.
   *
   * Phaser 4 only honours a `GeometryMask` on the Canvas renderer; under
   * WebGL the clip is a Mask filter (see `ContainerClip`).
   */
  public streetMapClip: ContainerClip | null = null;
  /** Zoom control objects (owned by `hudContainer`, rebuilt on refresh). */
  public streetZoomControls: Phaser.GameObjects.GameObject[] = [];
  /** Active drag-to-pan gesture on the street backdrop (null when idle). */
  public streetPanDrag: { lastX: number; lastY: number } | null = null;
  /**
   * Signature of the street slot set currently rendered. Zooming/panning only
   * rebuilds the street layer when the visible slot set actually changes, so
   * smooth panning does not re-create game objects on every pointer move.
   */
  private streetRenderedKey = '';

  // Display containers
  public hudContainer!: Phaser.GameObjects.Container;
  public streetContainer!: Phaser.GameObjects.Container;
  public marketContainer!: Phaser.GameObjects.Container;
  public incidentQueueContainer!: Phaser.GameObjects.Container;
  public handContainer!: Phaser.GameObjects.Container;
  /**
   * Persistent opaque panel behind the player hand (MS-0MVPWQIPZ002PHPD).
   * Root-level so it renders below every hand-layer object; rebuilt by
   * `refreshPlayerHand` and destroyed with the scene's display list.
   */
  public handPanelGraphics?: Phaser.GameObjects.Graphics;

  /**
   * The management-company Staff Pile container (MS-0MWBWKZ1G006IBH2): a
   * compact fan of card faces, count badge and hover hit area, in the
   * bottom-right column above the End Turn row (MS-0MWE6AULW004EATJ). A
   * root-level container at `STAFF_PILE_DEPTH` (below the hand layer),
   * rebuilt by `refreshPlayerHand` and destroyed with the scene.
   */
  public staffPileContainer?: Phaser.GameObjects.Container;

  /** The pile's hover hit area (clamped to the free band right of the hand). */
  public staffPileHitArea?: Phaser.GameObjects.Rectangle;

  /**
   * Per-member face hit areas on the Staff Pile fan (MS-0MX5AGKLE0087H5E), in
   * draw order (newest hire last/top). Rebuilt with the pile; undefined when
   * the pile is absent, in replay mode or when the band was clamped away.
   */
  public staffPileMemberHitAreas?: Phaser.GameObjects.Rectangle[];

  public actionContainer!: Phaser.GameObjects.Container;

  // Activity Log panel
  public logContainer!: Phaser.GameObjects.Container;
  public logContentContainer!: Phaser.GameObjects.Container;
  public logMaskGraphics: Phaser.GameObjects.Graphics | null = null;
  public logContentMask: Phaser.Display.Masks.GeometryMask | null = null;
  /**
   * Renderer-aware clip for the Activity Log scroll area.
   *
   * Canvas applies `logContentMask` (a `GeometryMask`); WebGL applies a Mask
   * filter instead, because `setMask` is a no-op there (see `ContainerClip`).
   */
  public logContentClip: ContainerClip | null = null;
  public logScrollOffset = 0;
  public logMaxScroll = 0;
  public logTotalContentH = 0;
  /** Whether the log should auto-scroll to show the latest entry on each refresh.
   * Starts `true` so the log defaults to showing the bottom (newest entries).
   * Set to `false` when the player scrolls up to read history; re-engages
   * automatically when they wheel-scroll back to the bottom (see
   * `MainStreetRenderer.refreshLog` and `MainStreetInputManager.handleLogWheel`). */
  public logAutoScroll = true;
  public logPrevEntryCount = 0;
  /**
   * Active Activity Log view filter (`'all' | 'human' | 'ai'`), presentation-
   * only (epic MS-0MW1ZGM1F0010DQW). Defaults to `'all'`; reset to `'all'` on
   * scene creation / new game (never persisted to save data — see the
   * lifecycle reset block). The controls-row child mutates it via the shared
   * `createActionButton` controls; the renderer reads it through the pure
   * predicate (`filterLogEntries`).
   */
  public logFilter: LogFilter = 'all';
  /**
   * The filter-controls row container (All / You / AI), built in
   * `createContainers` beneath the title bar (MS-0MW3PFSMB002EIY6). Always
   * present after containers exist; `refreshLogFilterRow` hides it when
   * `shouldShowLogFilterControls` is false (single-player / tutorial).
   */
  public logFilterRow?: Phaser.GameObjects.Container | undefined;
  /**
   * The three filter buttons with the filter value each selects, used by
   * `refreshLogFilterRow` to repaint the active/inactive treatment. Built
   * alongside {@link logFilterRow}.
   */
  public logFilterControls?: ReadonlyArray<{ filter: LogFilter; button: Phaser.GameObjects.Container }> | undefined;
  /**
   * The filter the log was last rendered with. A change to `logFilter` is a
   * re-render trigger even when the entry count is unchanged (tracked
   * alongside `logPrevEntryCount`), so selecting a filter re-renders a
   * same-length log. Not updated while the deferral gate is set, so a filter
   * change made during end-of-turn deferral applies on the next render
   * (MS-0MW3PFRV6003LJLD).
   */
  public logPrevFilter: LogFilter = 'all';
  /** When true, `refreshLog` suppresses rendering of new entries so they
   * only appear after the upcoming/phase UI has been displayed to the player.
   * Cleared in `finalizeTurn` after `startTurnPhase` completes.
   * Also reset to `false` on scene creation (`createScene`) so a deferral left
   * set across a scene restart cannot blank the log (MS-0MV14JDUG000E1V6).
   * (MS-0MURBOD2E009SOM2) */
  public logDeferredUntilPhaseComplete = false;
  /** The index of the first entry displayed in the current log window (for windowed rendering). */
  public logRenderedStartIdx = 0;

  // Challenge Tracker panel
  public challengeContainer!: Phaser.GameObjects.Container;

  /**
   * Civic Ledger panel (`MS-0MWZ7C5KG003EKSD`): one row per live storyline
   * thread. Hidden entirely when no thread is live.
   */
  public civicLedgerContainer!: Phaser.GameObjects.Container;


  // Overlay objects
  public overlayObjects: Phaser.GameObjects.GameObject[] = [];

  /**
   * Monotonic generation counter, incremented on every `createScene` (initial
   * boot and every `scene.restart()`). Async overlay callbacks capture the
   * value at presentation time and discard their result when the scene has
   * restarted since, so a late game-over presentation or stats-chart handle can
   * never add content to a fresh run (MS-0MW6H5R340033GJJ).
   */
  public sceneRestartGeneration = 0;

  // HUD animation state
  public previousCoins: number | null = null;
  public previousReputation: number | null = null;

  /**
   * Display-only running totals shown while the end-of-turn deferred window is
   * active (MS-0MUYAESVU007X2U8). They start at the pre-animation values and
   * step with the reconciliation flights (coins/reputation arriving at or
   * leaving the HUD) so the player sees the totals build, landing exactly on
   * the post-reconciliation value. Presentation-only: never read by the engine
   * and never a substitute for `state`. `null` means "not counting" — the HUD
   * falls back to `previousCoins` / `previousReputation` (and then `state`),
   * which is the reduced-motion / replay / legacy behaviour.
   */
  public displayedCoins: number | null = null;
  public displayedReputation: number | null = null;

  /**
   * True once the phased income choreography has stepped the display-only
   * totals for the current end-of-turn reconciliation. Used to avoid
   * double-counting the incident's (a.k.a. "Upcoming") delta, which is flown
   * once in the `upcoming` phase and again in the incident reveal
   * (MS-0MUYAESVU007X2U8). Reset at endTurn() start and on scene creation.
   */
  public displayedIncomeCounted = false;

  /**
   * Live HUD total text objects, stored by `refreshHud()` (MS-0MUYAESVU007X2U8).
   * The display-only reconciliation steps re-render them in place so the
   * running totals visibly count without a full (transient-clearing) refresh.
   */
  public hudCoinText: any = null;
  public hudRepText: any = null;

  /**
   * Live on-screen anchors of the HUD number centres, published by
   * `refreshHud()` every time the HUD strip re-renders
   * (MS-0MUYT57J80021CWW). `x` is the centre of the numeric portion of the
   * `Coins: N` / `Reputation: N` label (label origin + prefix width +
   * number-width/2), `y` is the HUD strip baseline (`hudY`). `null` before
   * the first HUD render. Single source of truth for every coin/reputation →
   * HUD flight destination (income collection, collection, Upcoming deltas,
   * incident delta bubbles, sell refund, HUD delta pops); the animators
   * consume these and fall back to the legacy approximate coordinates only
   * when no render has happened yet.
   */
  public hudCoinAnchor: { x: number; y: number } | null = null;
  public hudRepAnchor: { x: number; y: number } | null = null;

  /**
   * Live per-seat flight anchors published by
   * `renderCompetitiveScoreboard()` every time the competitive scoreboard
   * re-renders (MS-0MW083MAN004JSCH, parent MS-0MVWNS9L7007CTK9 AC3/AC6(b)).
   *
   * One entry per rendered seat row, keyed by the row's `playerId`, valued with
   * that row's own centre x / baseline y — the same anchor shape as
   * `hudCoinAnchor` / `hudRepAnchor`, but per seat instead of shared. The AI
   * "bank" is, for now, the seat's summary row position: this map is the
   * deliberately swappable seam a real AI bank renderer replaces later, with no
   * animator changes.
   *
   * `null` before the first competitive render (and after every transient HUD
   * clear — see `refreshHud`), so consumers must fall back to
   * `hudSeatFallback(layout, seatIndex, seatCount)` when it is null or the seat
   * id is absent. Reassigned (never merged) on each render, so a shrunk roster
   * or a re-layout never leaves stale seat geometry behind. Single-player runs
   * never publish it.
   */
  public hudSeatAnchors: Record<number, { x: number; y: number }> | null = null;

  /**
   * True while the end-of-turn income collection animation is running
   * (coins/pips flying to the HUD). Suppresses the immediate HUD delta pop
   * in `animateHudValueChanges` so the collection's final "+total" pop is
   * the single landing feedback. Set/reset by `MainStreetAnimator`; always
   * false under reduced motion and in replay/headless modes.
   */
  public incomeCollectionActive = false;

  /**
   * True once the deferred end-of-turn deltas have been applied to state
   * (CG-0MTR72P14000VO6Q). Guarded so income and incident animations apply
   * the deltas at most once between them. Reset to false at endTurn() start.
   */
  public endOfTurnDeltasApplied = false;

  /**
   * True while the end-of-turn incident reveal animation is in flight
   * (incident card flight + hold, CG-0MTR72P14000VO6Q). Together with
   * `incomeCollectionActive` it defines the "deferred window" during which
   * `refreshHud()` renders `previousCoins` / `previousReputation` instead of
   * the post-delta state. Cleared in the reveal's completion cleanup.
   */
  public incidentRevealActive = false;
  public transferAnimationCount = 0;
  public activeTransferTweens = new Set<Phaser.Tweens.Tween>();
  public activeTransferVisuals = new Set<Phaser.GameObjects.GameObject>();
  public hiddenTransferSourceCardIds = new Set<string>();

  // Persistent market-card selection UX
  public marketSelectionManager!: SingleSelectionManager;
  public marketSelectionByCardId = new Map<string, SelectionController>();
  public selectedMarketCardId: string | null = null;

  // SVG debug overlay (opt-in via ?msSvgDebug=1)
  public svgDebugEnabled = false;
  public svgDebugText?: Phaser.GameObjects.Text;

  // Undo/Redo manager for market actions (per-scene)
  public undoManager!: UndoRedoManager;

  /**
   * Challenge IDs already celebrated this turn (CG-0MU8MZBV4007HF1Q). The
   * per-action evaluation celebrates a completion immediately; the end-of-turn
   * celebration skips any ID in this set so a challenge never fires twice.
   * Cleared at the start of each day and on undo.
   */
  public celebratedChallengeIds: Set<string> = new Set();

  // Drag-and-drop buy-to-slot (business cards → street slots)
  public dragDropManager?: DragDropManager;

  constructor(config?: Partial<Phaser.Types.Scenes.SettingsConfig>) {
    super({ key: 'MainStreetScene', ...(config ?? {}) });
    this.msLifecycleManager = new MainStreetLifecycleManager(this);
  }

  /** Stores raw SVG text for each card template (fetched in preload, used for lazy rasterisation). */
  public cardSvgSources: Map<string, string> = new Map();
  /** Resolves when all SVG source fetches started in preload have settled. */
  public cardSvgLoadPromise: Promise<void> = Promise.resolve();

  // Preload placeholder SVG used for visual scale testing in the market
  public preload(...args: any[]): any {
    return (this.msLifecycleManager as any).preload.apply(this.msLifecycleManager, args);
  }

  // ── Create ──────────────────────────────────────────────
  public create(...args: any[]): any {
    return (this.msLifecycleManager as any).create.apply(this.msLifecycleManager, args);
  }

  // ── Header ──────────────────────────────────────────────
  public createHeader(...args: any[]): any {
    return (this.msRenderer as any).createHeader.apply(this.msRenderer, args);
  }

  /**
   * Prewarms SVG textures for cards that will be visible on initial render.
   * This rasterises them at the exact pixel sizes needed for the current layout,
   * ensuring crisp rendering on HiDPI displays.
   */
  public prewarmVisibleCardTextures(...args: any[]): any {
    return (this.msSvgTextureManager as any).prewarmVisibleCardTextures.apply(this.msSvgTextureManager, args);
  }

  /** Extracts the base template ID from a card ID (strips copy suffixes like -0, -1). */
  public templateIdFromCardId(...args: any[]): any {
    return (this.msSvgTextureManager as any).templateIdFromCardId.apply(this.msSvgTextureManager, args);
  }

  /**
   * Lazily request a card texture for the given render size.
   * If generation succeeds, trigger a refresh so the SVG texture is used.
   */
  public requestCardTexture(...args: any[]): any {
    return (this.msSvgTextureManager as any).requestCardTexture.apply(this.msSvgTextureManager, args);
  }
  public computeLayout(...args: any[]): any {
    return (this.msRenderer as any).computeLayout.apply(this.msRenderer, args);
  }
  public createContainers(...args: any[]): any {
    return (this.msRenderer as any).createContainers.apply(this.msRenderer, args);
  }
  public initSvgDebugOverlay(...args: any[]): any {
    return (this.msInputManager as any).initSvgDebugOverlay.apply(this.msInputManager, args);
  }
  public updateSvgDebugOverlay(...args: any[]): any {
    return (this.msInputManager as any).updateSvgDebugOverlay.apply(this.msInputManager, args);
  }
  public handleResize(...args: any[]): any {
    return (this.msLifecycleManager as any).handleResize.apply(this.msLifecycleManager, args);
  }

  /**
   * Per-frame animation hook. Drives the ambient pedestrian wander
   * (MS-0MUYGFW7T00579Z1). Defensive: a throwing layer can never stall the
   * game loop or the turn.
   */
  public update(_time: number, delta: number): void {
    try {
      this.msPedestrians?.update(delta);
    } catch (_) {
      // Presentation-only.
    }
  }

  // ── Campaign / Meta-Progression ─────────────────────────

  /**
   * Loads campaign progress (or creates defaults) and sets up the game
   * with tier-filtered decks. Campaign loading is async but the scene
   * continues with default progress if the load is still pending.
   */
  public loadCampaignAndSetup(...args: any[]): any {
    return (this.msLifecycleManager as any).loadCampaignAndSetup.apply(this.msLifecycleManager, args);
  }

  /**
   * Check for a saved run checkpoint on startup.
   * If found, shows a resume overlay with [Resume] and [New Game] buttons.
   * Delegates to MainStreetLifecycleManager.checkForSavedCheckpoint().
   */
  public checkForSavedCheckpoint(...args: any[]): any {
    return (this.msLifecycleManager as any).checkForSavedCheckpoint.apply(this.msLifecycleManager, args);
  }

  /**
   * Updates campaign progress after a completed run (win or loss).
   * Evaluates tier unlocks and persists the updated campaign.
   * Returns a Promise that resolves when the update is done (or
   * immediately if no campaign / store is available).
   */
  public updateCampaignProgress(...args: any[]): any {
    return (this.msLifecycleManager as any).updateCampaignProgress.apply(this.msLifecycleManager, args);
  }

  /**
   * Updates standalone player statistics after a completed run.
   * Delegates to MainStreetLifecycleManager.updateStats().
   */
  public updateStats(gameResult: 'win' | 'loss', finalScore: number): Promise<void> {
    return (this.msLifecycleManager as any).updateStats(gameResult, finalScore);
  }

  // ── Day flow ────────────────────────────────────────────
  public startTurnPhase(...args: any[]): any {
    return (this.msTurnController as any).startTurnPhase.apply(this.msTurnController, args);
  }
  public endTurn(...args: any[]): any {
    return (this.msTurnController as any).endTurn.apply(this.msTurnController, args);
  }

  /**
   * Post-action out-of-actions trigger (MS-0MW3O2NBM001CLKW).
   *
   * Called by every action-completion site — the market / drag-drop /
   * placement / event-play handlers — once the triggering action's
   * animations and audio have completed. Resolves the live trigger state
   * from the scene and dispatches through the shared trigger: auto-advance
   * via `this.endTurn()` (the identical code path the **End Turn** button
   * handler uses) or, when the setting is off, the out-of-actions explainer
   * dialog seam. Sets the once-per-turn latch when the trigger fires.
   *
   * Presentation-only: it never throws into an action completion and never
   * blocks the market phase.
   */
  public maybeRunOutOfActionsTrigger(): void {
    try {
      const fired = runPostActionOutOfActionsHook({
        latchFired: this.outOfActionsLatchFired,
        actionsRemaining: this.state?.actionsRemaining ?? 0,
        uiPhase: this.uiPhase,
        autoAdvanceEnabled: isAutoAdvanceTurnEnabled(),
        endTurnAllowed: (this.msLifecycleManager as any)?.isTutorialActionAllowed?.('end-turn') ?? null,
        humanSeatTurn: canHumanSeatAct(this.state),
        endTurn: () => this.endTurn(),
        showDialog: () => this.showOutOfActionsDialog(),
      });
      if (fired) this.outOfActionsLatchFired = true;
    } catch {
      // presentation-only — the trigger must never stall an action completion.
    }
  }

  // ── Refresh display ─────────────────────────────────────
  public refreshAll(...args: any[]): any {
    return (this.msRenderer as any).refreshAll.apply(this.msRenderer, args);
  }

  // ── HUD ─────────────────────────────────────────────────
  public refreshHud(...args: any[]): any {
    return (this.msRenderer as any).refreshHud.apply(this.msRenderer, args);
  }

  /**
   * Re-render the on-screen HUD totals in place from the display-only running
   * totals (MS-0MUYAESVU007X2U8) — used by the reconciliation steps so the
   * text counts without a full transient-clearing refresh.
   */
  public syncHudTotals(...args: any[]): any {
    return (this.msRenderer as any).syncHudTotals.apply(this.msRenderer, args);
  }

  public animateHudValueChanges(...args: any[]): any {
    return (this.msAnimator as any).animateHudValueChanges.apply(this.msAnimator, args);
  }

  public getMarketCardCenter(...args: any[]): any {
    return (this.msAnimator as any).getMarketCardCenter.apply(this.msAnimator, args);
  }

  public getStreetSlotCenter(...args: any[]): any {
    return (this.msAnimator as any).getStreetSlotCenter.apply(this.msAnimator, args);
  }

  public getHandCardCenter(...args: any[]): any {
    return (this.msAnimator as any).getHandCardCenter.apply(this.msAnimator, args);
  }

  /**
   * Predicted resting position for a business card bought into the hand at the
   * given insert index. Single source of truth for market→hand transfer
   * animation targets — delegates to the merged HandView's
   * `getInsertionPosition` so the animation always ends exactly where the
   * rendered card will rest (the hand is centred on `handCenterX`).
   */
  public getBusinessHandInsertionPosition(insertIndex: number): { x: number; y: number } {
    return this.msRenderer.handView.getInsertionPosition(insertIndex);
  }

  /**
   * Predicted resting position for an event card bought into the hand at the
   * given insert index. Single source of truth for market→hand transfer
   * animation targets — delegates to the merged HandView's
   * `getInsertionPosition` (events share the single horizontal hand row).
   */
  public getEventHandInsertionPosition(insertIndex: number): { x: number; y: number } {
    return this.msRenderer.handView.getInsertionPosition(insertIndex);
  }

  public createTransferCardVisual(...args: any[]): any {
    return (this.msAnimator as any).createTransferCardVisual.apply(this.msAnimator, args);
  }

  public cleanupTransferAnimations(...args: any[]): any {
    return (this.msAnimator as any).cleanupTransferAnimations.apply(this.msAnimator, args);
  }

  public animateTransferFromMarket(...args: any[]): any {
    return (this.msAnimator as any).animateTransferFromMarket.apply(this.msAnimator, args);
  }

  // ── Challenge Tracker ───────────────────────────────────
  public refreshChallengeTracker(...args: any[]): any {
    return (this.msRenderer as any).refreshChallengeTracker.apply(this.msRenderer, args);
  }

  // ── Civic Ledger (MS-0MWZ7C5KG003EKSD) ──────────────────
  public refreshCivicLedger(...args: any[]): any {
    return (this.msRenderer as any).refreshCivicLedger.apply(this.msRenderer, args);
  }

  // ── Street Grid ─────────────────────────────────────────
  public refreshStreetGrid(...args: any[]): any {
    return (this.msRenderer as any).refreshStreetGrid.apply(this.msRenderer, args);
  }

  // ── Street-map camera (CG-0MTH9OVMC001V44E) ──────────────

  /**
   * Seeds the camera from the computed layout (once) and re-clamps it against
   * the current layout/lattice. Safe to call repeatedly — `handleResize()`
   * recomputes `layout`, and re-clamping keeps the map framed.
   */
  public ensureStreetCamera(): void {
    if (!this.layout) return;
    if (!this.streetCameraReady) {
      this.streetCamera = defaultStreetCamera(this.layout);
      this.streetCameraReady = true;
    }
    this.streetCamera = clampStreetCamera(this.streetCamera, this.layout, this.streetViewLattice);
  }

  /** Public snapshot of the camera state (used by tests and save/load). */
  public getStreetCameraState(): StreetCameraState {
    this.ensureStreetCamera();
    return { ...this.streetCamera };
  }

  /**
   * Restores a previously captured camera state (used by tests and, later, by
   * checkpoint resume). The value is clamped to the current lattice.
   */
  public setStreetCameraState(camera: Partial<StreetCameraState> | null | undefined): void {
    if (!camera || !this.layout) return;
    const zoomLevel = camera.zoomLevel ?? this.streetCamera.zoomLevel;
    // Grow the view lattice to cover the restored zoom level first, so a save
    // taken while zoomed out rehydrates with its neighbouring streets visible
    // (CG-0MT5Y1X5T001M4S6).
    this.growViewLatticeForZoom(zoomLevel);
    this.streetCamera = clampStreetCamera(
      {
        zoomLevel,
        focusX: camera.focusX ?? this.streetCamera.focusX,
        focusY: camera.focusY ?? this.streetCamera.focusY,
      },
      this.layout,
      this.streetViewLattice,
    );
    this.streetCameraReady = true;
    this.applyStreetCamera(false);
    this.syncStreetRender();
  }

  /**
   * Copies the live scene camera into `state.streetCamera` so the next
   * checkpoint/save captures the current zoom + pan (CG-0MTH9OWF2002YQQ3).
   * No-op when there is no state (e.g. before setup).
   */
  public syncStreetCameraToState(): void {
    if (!this.state) return;
    this.state.streetCamera = this.getStreetCameraState();
  }

  /**
   * Restores the scene camera from `state.streetCamera` after a save is
   * rehydrated (CG-0MTH9OWF2002YQQ3). Missing/degenerate values fall back to
   * the default camera, and the value is clamped to the current lattice.
   * No-op when there is no state or layout.
   */
  public syncStreetCameraFromState(): void {
    if (!this.state || !this.layout) return;
    const saved = this.state.streetCamera;
    this.setStreetCameraState(saved ?? undefined);
  }

  /**
   * Re-renders the street layer only when the set of visible slots changed.
   * Called after every camera change; the transform itself is applied
   * separately so panning stays cheap.
   */
  private syncStreetRender(): void {
    if (!this.layout) return;
    const key = visibleMapSlots(
      this.streetCamera,
      this.layout,
      this.streetViewLattice,
      this.streetPlayableLattice,
    )
      .map((node) => `${node.cellX},${node.cellY},${node.slotIndex},${node.gameplayIndex}`)
      .join('|');
    if (key === this.streetRenderedKey) return;
    this.streetRenderedKey = key;
    this.refreshStreetGrid();
  }

  /**
   * Sets the map zoom level (1 = legacy framing, higher = zoomed out) and
   * re-applies the street transform. Zoom is always available.
   *
   * The view lattice auto-grows with the zoom level so that zooming out
   * actually reveals neighbouring streets: level N → lattice (2N−1)×(2N−1).
   * It only ever grows (never shrinks), so zooming back in does not discard
   * revealed streets; `visibleMapSlots()` culls whatever is off-screen.
   */
  public setStreetZoomLevel(zoomLevel: number, animate = true): void {
    this.ensureStreetCamera();
    const clamped = clampZoomLevel(zoomLevel);
    this.streetCamera = clampStreetCamera(
      { ...this.streetCamera, zoomLevel: clamped },
      this.layout,
      this.streetViewLattice,
    );

    // Auto-grow the view lattice to match the zoom level, so zooming out
    // actually reveals neighbouring streets.
    this.growViewLatticeForZoom(clamped);

    // Apply the transform first so an animated zoom tweens from the old
    // framing; the visibility sync then re-renders without interrupting it.
    this.applyStreetCamera(animate);
    this.syncStreetRender();
  }

  /**
   * Grows the displayed view lattice so a zoom level can reveal its ring of
   * neighbouring streets: level N needs a (2N−1)×(2N−1) lattice. The lattice
   * only ever grows (never shrinks) — `visibleMapSlots()` culls slots outside
   * the viewport rect, so a larger-than-needed lattice never renders extra
   * streets. Returns true when the lattice changed.
   */
  private growViewLatticeForZoom(zoomLevel: number): boolean {
    const needed = Math.max(1, 2 * clampZoomLevel(zoomLevel) - 1);
    if (needed <= this.streetViewLattice.cols && needed <= this.streetViewLattice.rows) {
      return false;
    }
    this.streetViewLattice = {
      cols: Math.max(this.streetViewLattice.cols, needed),
      rows: Math.max(this.streetViewLattice.rows, needed),
    };
    this.streetRenderedKey = '';
    return true;
  }

  /** Zooms the street map out by one level (reveals neighbouring streets). */
  public zoomStreetOut(animate = true): void {
    this.setStreetZoomLevel(zoomOutLevel(this.streetCamera.zoomLevel), animate);
  }

  /** Zooms the street map in by one level (back toward the legacy framing). */
  public zoomStreetIn(animate = true): void {
    this.setStreetZoomLevel(zoomInLevel(this.streetCamera.zoomLevel), animate);
  }

  /** Pans the street map by a screen-pixel delta (clamped to the map bounds). */
  public panStreetBy(dxScreen: number, dyScreen: number): void {
    this.ensureStreetCamera();
    this.streetCamera = panStreetCamera(
      this.streetCamera,
      dxScreen,
      dyScreen,
      this.layout,
      this.streetViewLattice,
    );
    this.applyStreetCamera(false);
    this.syncStreetRender();
  }

  /** Returns the map to the default 1× framing. */
  public resetStreetCamera(animate = true): void {
    if (!this.layout) return;
    this.streetCamera = defaultStreetCamera(this.layout);
    this.streetCameraReady = true;
    this.applyStreetCamera(animate);
    this.syncStreetRender();
  }

  /**
   * Sets the number of street cells displayed by the map (each cell is a 2×5
   * street). Neighbouring cells are view-only until the expanded-grid slices
   * make them playable. Always keeps the playable board's origin cell anchored
   * so the 1× framing is unchanged.
   */
  public setStreetViewLattice(cols: number, rows: number): void {
    const lattice: StreetLatticeDims = {
      cols: Math.max(1, Math.floor(cols)),
      rows: Math.max(1, Math.floor(rows)),
    };
    this.streetViewLattice = lattice;
    this.ensureStreetCamera();
    this.streetRenderedKey = '';
    this.applyStreetCamera(true);
    this.syncStreetRender();
  }

  /** Current displayed street lattice (view cells). */
  public getStreetViewLattice(): StreetLatticeDims {
    return { ...this.streetViewLattice };
  }

  /** Current playable street lattice (street cells the player can build on). */
  public getStreetPlayableLattice(): StreetLatticeDims {
    return { ...this.streetPlayableLattice };
  }

  /** Visible, de-duplicated street-map slots (test/introspection hook). */
  public getVisibleStreetNodes(): any[] {
    return this.msRenderer?.getVisibleStreetNodes?.() ?? [];
  }

  /** Road bands drawn for the current lattice (test/introspection hook). */
  public getStreetRoadBands(): any[] {
    return this.msRenderer?.getStreetRoadBands?.() ?? [];
  }

  /**
   * Grows (or shrinks) the playable street board to a `cols`×`rows` lattice of
   * street cells (CG-0MTH9OW0H0005VKE).
   *
   * The state grid is re-indexed by world position (see
   * `MainStreetState.setStreetGridLattice`), so placed cards, sold flags and
   * ownership tags survive the change; plots outside a shrunken board are
   * dropped. The displayed view lattice is grown to at least the playable size
   * so every playable street is visible, then the street layer is rebuilt.
   *
   * Defaults to 1×1, so the shipping game is unchanged unless a caller expands
   * the board.
   */
  public setStreetPlayableLattice(cols: number, rows: number): void {
    const next: StreetLatticeDims = {
      cols: Math.max(1, Math.floor(cols)),
      rows: Math.max(1, Math.floor(rows)),
    };
    if (this.state) setStreetGridLattice(this.state, next.cols, next.rows);
    this.streetPlayableLattice = next;

    // Ensure the revealed lattice covers the playable board.
    const view = this.streetViewLattice;
    if (view.cols < next.cols || view.rows < next.rows) {
      this.setStreetViewLattice(Math.max(view.cols, next.cols), Math.max(view.rows, next.rows));
    }
    this.ensureStreetCamera();
    this.streetRenderedKey = '';
    this.applyStreetCamera(false);
    this.syncStreetRender();
  }

  /**
   * Applies the camera to the street layer (container scale/position plus the
   * viewport mask). Delegates to the renderer, which owns the Phaser objects.
   * Zoom animations are skipped under reduced motion (`animate` is ignored).
   */
  public applyStreetCamera(animate = false): void {
    this.ensureStreetCamera();
    (this.msRenderer as any)?.applyStreetCamera?.(animate);
  }

  /** Rebuilds the zoom control cluster (always-available +/- buttons). */
  public refreshStreetZoomControls(): void {
    (this.msRenderer as any)?.refreshStreetZoomControls?.();
  }

  /** Converts a map-local point of the street layer to canvas coordinates. */
  public streetLocalToScreen(point: { x: number; y: number }): { x: number; y: number } {
    this.ensureStreetCamera();
    return localToScreen(point, this.streetCamera, this.layout);
  }

  /** Converts canvas coordinates into street map-local space. */
  public streetScreenToLocal(point: { x: number; y: number }): { x: number; y: number } {
    this.ensureStreetCamera();
    return screenToLocal(point, this.streetCamera, this.layout);
  }

  /**
   * Test/API hook returning the current camera together with the derived
   * container transform, so browser tests can assert the framed view.
   */
  public getStreetCameraForTest(): {
    camera: StreetCameraState;
    lattice: StreetLatticeDims;
    scale: number;
    containerX: number;
    containerY: number;
  } {
    const camera = this.getStreetCameraState();
    const container = this.streetContainer;
    return {
      camera,
      lattice: this.getStreetViewLattice(),
      scale: container?.scaleX ?? 1,
      containerX: container?.x ?? 0,
      containerY: container?.y ?? 0,
    };
  }

  /**
   * Initialises the street-map camera and its always-available controls.
   * Called once from the lifecycle `create()` after the containers exist.
   */
  public initStreetCamera(): void {
    this.ensureStreetCamera();
    (this.msRenderer as any)?.installStreetMapMask?.();
    (this.msInputManager as any)?.initStreetCameraControls?.();
    this.streetRenderedKey = this.layout
      ? visibleMapSlots(
          this.streetCamera,
          this.layout,
          this.streetViewLattice,
          this.streetPlayableLattice,
        )
          .map((node) => `${node.cellX},${node.cellY},${node.slotIndex},${node.gameplayIndex}`)
          .join('|')
      : '';
    this.applyStreetCamera(false);
  }
  public drawBusinessSlot(...args: any[]): any {
    return (this.msRenderer as any).drawBusinessSlot.apply(this.msRenderer, args);
  }
  public drawEmptySlot(...args: any[]): any {
    return (this.msRenderer as any).drawEmptySlot.apply(this.msRenderer, args);
  }

  // ── Market ──────────────────────────────────────────────
  public refreshMarket(...args: any[]): any {
    return (this.msRenderer as any).refreshMarket.apply(this.msRenderer, args);
  }
  public drawMarketRow(...args: any[]): any {
    return (this.msRenderer as any).drawMarketRow.apply(this.msRenderer, args);
  }
  public templateKeyForCard(...args: any[]): any {
    return (this.msSvgTextureManager as any).templateKeyForCard.apply(this.msSvgTextureManager, args);
  }
  public drawMarketCard(...args: any[]): any {
    return (this.msRenderer as any).drawMarketCard.apply(this.msRenderer, args);
  }

  // ── Incident Deck Panel (private accessors; names retain the legacy
  // ── 'IncidentQueue' for API/test compatibility) ──
  public refreshIncidentQueue(...args: any[]): any {
    return (this.msRenderer as any).refreshIncidentQueue.apply(this.msRenderer, args);
  }
  public drawIncidentCard(...args: any[]): any {
    return (this.msRenderer as any).drawIncidentCard.apply(this.msRenderer, args);
  }

  // ── Player Hand ────────────────────────────────────────────
  public refreshPlayerHand(...args: any[]): any {
    return (this.msRenderer as any).refreshPlayerHand.apply(this.msRenderer, args);
  }
  public drawHeldEventCard(...args: any[]): any {
    return (this.msRenderer as any).drawHeldEventCard.apply(this.msRenderer, args);
  }
  public onPlayHeldEvent(...args: any[]): any {
    return (this.msTurnController as any).onPlayHeldEvent.apply(this.msTurnController, args);
  }

  // ── Action buttons ──────────────────────────────────────
  public refreshActionButtons(...args: any[]): any {
    return (this.msRenderer as any).refreshActionButtons.apply(this.msRenderer, args);
  }

  // Refresh market proxy (forward to turn controller)
  public onRefreshMarketClick(...args: any[]): any {
    return (this.msTurnController as any).onRefreshMarketClick.apply(this.msTurnController, args);
  }

  /**
   * Market re-roll button entry point (MS-0MUOSULQ700186PP AC1): routes to the
   * Investor's free re-roll handler. The button prefers this when the free
   * re-roll is available and falls back to `onRefreshMarketClick` otherwise.
   */
  public onFreeMarketRerollClick(...args: any[]): any {
    return (this.msTurnController as any).onFreeMarketRerollClick.apply(this.msTurnController, args);
  }

  /**
   * Begins a staff relocation (MS-0MUOSULQ700186PP AC2) after the Manage-Card
   * dialog's [ Move staff ] button is pressed. Delegates to the turn
   * controller, which validates the move and enters the `moving-staff` phase.
   */
  public beginStaffMove(staffId: string): void {
    this.pendingStaffMoveId = staffId;
    (this.msTurnController as any).onMoveStaffClick(staffId);
  }

  /** Completes a pending staff relocation at the clicked business slot. */
  public onMoveStaffDestination(slotIndex: number): void {
    (this.msTurnController as any).onMoveStaffDestinationClick(slotIndex);
  }

  // ── Staff Pile context-menu seams (MS-0MX5AGKLE0087H5E) ──────
  /**
   * Arms a staff relocation through the same turn-controller seam the roster's
   * **Move** button uses (`onMoveStaffClick`).
   */
  public onMoveStaffClick(staffId: string): void {
    (this.msTurnController as any).onMoveStaffClick(staffId);
  }

  /** Commits the armed relocation to `slotIndex` (same seam as the click). */
  public onMoveStaffDestinationClick(slotIndex: number): void {
    (this.msTurnController as any).onMoveStaffDestinationClick(slotIndex);
  }

  /**
   * Opens the shared quoted lay-off confirm step for one staff member (the
   * Staff Pile context menu's `Lay off`). Delegates to the overlay manager's
   * `showStaffLayOffConfirm`, so the confirm and command match the roster.
   */
  public showStaffLayOffConfirm(staffId: string): void {
    if (
      this.msOverlayManager
      && typeof (this.msOverlayManager as any).showStaffLayOffConfirm === 'function'
    ) {
      (this.msOverlayManager as any).showStaffLayOffConfirm(staffId);
    }
  }

  /**
   * Opens the Company Roster through the **same** `renderer.onOpenCompanyRoster`
   * hand-off the pile's primary click uses, so the menu entry and a left click
   * take the identical path.
   */
  public openCompanyRoster(): void {
    const handoff = (this.msRenderer as { onOpenCompanyRoster?: () => void } | undefined)
      ?.onOpenCompanyRoster;
    if (handoff) {
      handoff();
      return;
    }
    this.showCompanyRoster();
  }

  /** Cancels a pending staff relocation, returning to the market phase. */
  public cancelStaffMove(): boolean {
    return (this.msTurnController as any).cancelStaffMove();
  }

  /** Staff peek action proxy (forward to turn controller, CG-0MSXOW6GN008ZSMN). */
  public onPeekClick(...args: any[]): any {
    return (this.msTurnController as any).onPeekClick.apply(this.msTurnController, args);
  }

  /** Community Favour action proxy (forward to turn controller, CG-0MSTOATDQ005XDET). */
  public onCommunityFavourClick(...args: any[]): any {
    return (this.msTurnController as any).onCommunityFavourClick.apply(this.msTurnController, args);
  }

  public performUndo(...args: any[]): any {
    return (this.msTurnController as any).performUndo.apply(this.msTurnController, args);
  }
  public performRedo(...args: any[]): any {
    return (this.msTurnController as any).performRedo.apply(this.msTurnController, args);
  }
  public clearMarketSelection(...args: any[]): any {
    return (this.msInputManager as any).clearMarketSelection.apply(this.msInputManager, args);
  }
  public selectMarketCardById(...args: any[]): any {
    return (this.msInputManager as any).selectMarketCardById.apply(this.msInputManager, args);
  }
  public onHandBusinessCardClick(...args: any[]): any {
    return (this.msTurnController as any).onHandBusinessCardClick.apply(this.msTurnController, args);
  }
  public onHandEventCardClick(...args: any[]): any {
    return (this.msTurnController as any).onHandEventCardClick.apply(this.msTurnController, args);
  }
  public onDiscardHandCard(...args: any[]): any {
    return (this.msTurnController as any).onDiscardHandCard.apply(this.msTurnController, args);
  }
  public onHandUpgradeCardClick(...args: any[]): any {
    return (this.msTurnController as any).onHandUpgradeCardClick.apply(this.msTurnController, args);
  }
  /** Applies a held upgrade to a street business (hand context-menu seam). */
  public applyHandUpgradeToSlot(...args: any[]): any {
    return (this.msTurnController as any).applyHandUpgradeToSlot.apply(this.msTurnController, args);
  }
  public onBusinessCardClick(...args: any[]): any {
    return (this.msTurnController as any).onBusinessCardClick.apply(this.msTurnController, args);
  }
  public onSlotClick(...args: any[]): any {
    return (this.msTurnController as any).onSlotClick.apply(this.msTurnController, args);
  }
  public onEventCardClick(...args: any[]): any {
    return (this.msTurnController as any).onEventCardClick.apply(this.msTurnController, args);
  }
  public onUpgradeCardClick(...args: any[]): any {
    return (this.msTurnController as any).onUpgradeCardClick.apply(this.msTurnController, args);
  }
  public onStaffCardClick(...args: any[]): any {
    return (this.msTurnController as any).onStaffCardClick.apply(this.msTurnController, args);
  }

  public onSellCard(...args: any[]): any {
    return (this.msTurnController as any).onSellCard.apply(this.msTurnController, args);
  }

  /**
   * Shared street-sale seam (MS-0MX5AGJ9L000K3TO): the Manage Card dialog's
   * `[ Sell ]` button and the `street-sell` context-menu action both call this,
   * so the state transition, undo step, transcript entry, animation and
   * rejection feedback can never drift between the two entry points.
   */
  public sellStreetSlot(...args: any[]): any {
    return (this.msTurnController as any).sellStreetSlot.apply(this.msTurnController, args);
  }

  /**
   * Shared street-close seam (MS-0MX5AGJ9L000K3TO): the Manage Card dialog's
   * `[ Close ]` button and the `street-close` context-menu action both call
   * this.
   */
  public closeStreetSlot(...args: any[]): any {
    return (this.msTurnController as any).closeStreetSlot.apply(this.msTurnController, args);
  }

  // ── Activity Log ─────────────────────────────────────────

  /**
   * Rebuilds the log panel content from state.activityLog.
   * Only re-renders when entries have been added since the last call.
   */
  public refreshLog(...args: any[]): any {
    return (this.msRenderer as any).refreshLog.apply(this.msRenderer, args);
  }

  /** Updates the geometry mask rectangle to clip log content. */
  public updateLogMask(...args: any[]): any {
    return (this.msInputManager as any).updateLogMask.apply(this.msInputManager, args);
  }

  /** Handles mouse wheel events over the log panel area. */
  public handleLogWheel = (...args: any[]): any => {
    const ret = (this.msInputManager as any).handleLogWheel.apply(this.msInputManager, args);
    // After updating scroll offset, refresh the log to render the new entry window
    this.msRenderer?.refreshLog();
    return ret;
  };

  /** Applies the current scroll offset to the log content container. */
  public applyLogScroll(...args: any[]): any {
    return (this.msInputManager as any).applyLogScroll.apply(this.msInputManager, args);
  }

  getStreetContainer(): Phaser.GameObjects.Container {
    return this.streetContainer;
  }

  getMarketContainer(): Phaser.GameObjects.Container {
    return this.marketContainer;
  }

  getIncidentQueueContainer(): Phaser.GameObjects.Container {
    return this.incidentQueueContainer;
  }

  getHandContainer(): Phaser.GameObjects.Container {
    return this.handContainer;
  }

  getActionContainer(): Phaser.GameObjects.Container {
    return this.actionContainer;
  }

  /** Test helper: returns number of transfer animations triggered in this scene instance. */
  getTransferAnimationCountForTest(): number {
    return this.transferAnimationCount;
  }

  /** Test helper: returns count of hidden source cards while transfer animation is in progress. */
  getHiddenTransferSourceCardCountForTest(): number {
    return this.hiddenTransferSourceCardIds.size;
  }

  /** Test helper: returns current computed scene layout metrics. */
  getLayoutMetricsForTest(): SceneLayout {
    return { ...this.layout };
  }

  /** Test helper: returns rectangles for major play zones. */
  getSectionRectsForTest(): {
    market: { x: number; y: number; w: number; h: number };
    queue: { x: number; y: number; w: number; h: number };
    street: { x: number; y: number; w: number; h: number };
    hand: { x: number; y: number; w: number; h: number };
    action: { x: number; y: number; w: number; h: number };
  } {
    const l = this.layout;
    const market = {
      x: 20,
      y: l.marketTop - 10,
      w: l.gameW - 40,
      h: 2 * l.marketRowH + l.marketRowGap + 20,
    };
    const queue = {
      x: l.logX,
      y: l.queueTop - 10,
      w: l.logW,
      h: l.queueCardH + 24,
    };
    const street = {
      x: l.streetX,
      y: l.streetTop,
      w: l.streetCols * l.slotW + (l.streetCols - 1) * l.slotGap,
      h: STREET_ROWS * l.slotH + (STREET_ROWS - 1) * l.streetRowGap,
    };
    const hand = {
      x: 40,
      y: l.handY,
      w: l.handCardW,
      h: l.handCardH,
    };

    const rightX = l.gameW - 24;
    const actionRowY = l.actionY + 4;
    // Note: undo/redo buttons were removed from the action bar in the MS
    // migration (CG-0MQHARH7J004XP4V). They are now placed via the shared
    // initUndoRedoButtons() mechanism in the header area, not the action bar.
    // The hint control was removed by MS-0MVPWQLIH008R5M3: the action rect
    // covers only the right-aligned End Turn button (no reserved hint slot).
    const actionW = l.actionButtonW;
    const action = {
      x: rightX - actionW,
      y: actionRowY,
      w: actionW,
      h: l.actionButtonH,
    };

    return { market, queue, street, hand, action };
  }

  // ── Replay: load board state ─────────────────────────────

  /**
   * Inject a board state snapshot for the replay tool.
   *
   * Called by the replay adapter via `page.evaluate()`.
   * Updates internal scene state to reflect the given snapshot and emits
   * `state-settled` so the replay tool can take a screenshot.
   *
   * Accepts either the engine's serialized state shape (MainStreetSerializedState)
   * or a minimal snapshot containing a `seed` and optional `turn`.
   */
  public loadBoardState(...args: any[]): any {
    return (this.msLifecycleManager as any).loadBoardState.apply(this.msLifecycleManager, args);
  }

  // ── Game Over Overlay ───────────────────────────────────
  public showGameOverOverlay(...args: any[]): any {
    return (this.msOverlayManager as any).showGameOverOverlay.apply(this.msOverlayManager, args);
  }

  /**
   * Shows a sell confirmation overlay for a card on the street grid.
   *
   * @param slotIndex The grid slot index of the card being sold.
   * @param cardName  The display name of the card.
   * @param refund    The calculated refund amount in coins.
   * @param info      The detailed info text to display.
   */
  public showSellConfirmation(slotIndex: number, cardName: string, refund: number, info: string): void {
    if (this.msOverlayManager && typeof (this.msOverlayManager as any).showSellConfirmation === 'function') {
      (this.msOverlayManager as any).showSellConfirmation(slotIndex, cardName, refund, info);
      return;
    }
    // Fallback: if no overlay manager method exists, execute sell directly
    this.msTurnController?.onSlotClick?.(slotIndex);
  }

  /**
   * Destroys the staff-applicant overlay and resets its render bookkeeping
   * (CG-0MSTOATDU006UGAX). Safe to call when no overlay exists.
   */
  public clearApplicantOverlay(): void {
    const overlay = this.applicantOverlayContainer;
    if (overlay) {
      overlay.removeAll(true);
      try { this.hudContainer?.remove(overlay, true); } catch (_) { /* already detached */ }
    }
    this.applicantOverlayContainer = null;
    this.applicantRenderedId = null;
  }

  /**
   * Hire the pending staff applicant (CG-0MSTOATDU006UGAX).
   *
   * Action-free: consumes no daily action and costs 0 coins. The member is
   * employed at the applicant's target business slot (so its passive
   * specialization buff applies from the next income phase) and its salary
   * becomes an ongoing per-turn cost. Plays the walk-in tween toward that
   * slot before refreshing the HUD. If the engine rejects the hire (the slot
   * filled up since the applicant appeared) the applicant stays pending.
   */
  public onHireApplicant(): void {
    const pending = this.pendingApplicant
      ?? ((this.state as { pendingApplicant?: PendingApplicant | null }).pendingApplicant ?? null);
    if (!pending) return;

    const targetSlotIndex = pending.targetSlotIndex;
    const overlay = this.applicantOverlayContainer;

    try {
      hireStaffApplicant(this.state as any);
    } catch (e) {
      console.error('[MainStreet] hire applicant failed:', e);
      this.refreshAll();
      return;
    }

    // The engine clears state.pendingApplicant on success; a still-set value
    // means the target slot was full and the hire was rejected.
    const stillPending = (this.state as { pendingApplicant?: PendingApplicant | null }).pendingApplicant ?? null;
    if (stillPending != null) {
      this.pendingApplicant = stillPending;
      this.uiPhase = 'applicant';
      this.refreshAll();
      return;
    }

    this.pendingApplicant = null;
    this.uiPhase = 'market';
    this.playApplicantExit('walk-in', overlay, targetSlotIndex);
  }

  /**
   * Decline the pending staff applicant (CG-0MSTOATDU006UGAX).
   * Action-free and side-effect free: the card walks off to the right and
   * leaves the applicant pool (it is not returned to the staff deck).
   */
  public onDeclineApplicant(): void {
    const pending = this.pendingApplicant
      ?? ((this.state as { pendingApplicant?: PendingApplicant | null }).pendingApplicant ?? null);
    if (!pending) return;

    const overlay = this.applicantOverlayContainer;

    try {
      declineStaffApplicant(this.state as any);
    } catch (e) {
      console.error('[MainStreet] decline applicant failed:', e);
      this.refreshAll();
      return;
    }

    this.pendingApplicant = null;
    this.uiPhase = 'market';
    this.playApplicantExit('walk-off', overlay, pending.targetSlotIndex);
  }

  /**
   * Plays the applicant's exit tween — walk-in toward the target business
   * slot on hire, walk-off to the right on decline — then destroys the
   * overlay and refreshes the scene.
   *
   * Falls back to immediate cleanup when no overlay is rendered or no
   * animator is available (replay/headless mode, or reduced motion, which
   * completes synchronously inside the animator).
   *
   * @param direction 'walk-in' (hire) or 'walk-off' (decline).
   * @param overlay   The rendered applicant overlay, if any.
   * @param slotIndex Target business slot index (used by 'walk-in').
   */
  private playApplicantExit(
    direction: 'walk-in' | 'walk-off',
    overlay: Phaser.GameObjects.Container | null,
    slotIndex: number,
  ): void {
    const reducedMotion = (this as any).settingsPanel?.reducedMotion;
    const cardW = this.layout?.handCardW ?? 120;
    const cardH = this.layout?.handCardH ?? 170;

    const finish = (): void => {
      this.applicantAnimating = false;
      this.clearApplicantOverlay();
      this.refreshAll();
    };

    if (!overlay || !this.msAnimator) {
      finish();
      return;
    }

    this.applicantAnimating = true;
    if (direction === 'walk-in') {
      this.msAnimator.animateApplicantWalkIn(overlay, slotIndex, cardW, cardH, reducedMotion, finish);
    } else {
      this.msAnimator.animateApplicantWalkOff(overlay, cardW, cardH, reducedMotion, finish);
    }
  }

  /**
   * Shows the buy-and-play premium explainer dialog.
   *
   * Fires before a same-turn buy-and-play (click composite placement or
   * drag) commits a +50% premium charge (CG-0MT24X0SX007RLHN). Proceed
   * continues the placement at the premium price; cancel aborts it (the
   * card returns to where it came from with no coins deducted).
   *
   * @param cardName  Card being placed.
   * @param onProceed Callback when the player proceeds at the premium price.
   * @param onCancel  Callback when the player cancels.
   */
  public showBuyAndPlacePremiumDialog(cardName: string, onProceed: () => void, onCancel: () => void): void {
    if (this.msOverlayManager && typeof (this.msOverlayManager as any).showBuyAndPlacePremiumDialog === 'function') {
      (this.msOverlayManager as any).showBuyAndPlacePremiumDialog(cardName, onProceed, onCancel);
    }
  }

  /**
   * Presents the out-of-actions explainer dialog (setting off,
   * MS-0MW3O2O0V00042E5).
   *
   * The trigger's dialog seam (`hooks.showDialog`): the explainer overlay
   * content — copy, End Turn / Dismiss buttons and the auto-advance
   * checkbox — is delivered by the dialog work item on the overlay manager;
   * until it lands, this delegation is a safe no-op that leaves the player
   * in the market phase with End Turn still available.
   */
  public showOutOfActionsDialog(): void {
    if (this.msOverlayManager && typeof (this.msOverlayManager as any).showOutOfActionsDialog === 'function') {
      (this.msOverlayManager as any).showOutOfActionsDialog();
    }
  }

  /**
   * Shows the undo-challenge warning dialog (CG-0MU37CKRR008252I). Presented
   * by `performUndo` when undoing would revoke a challenge completion.
   *
   * @param challengeTitles Titles of the challenges that would be revoked.
   * @param onConfirm       Callback when the player chooses "Undo Anyway".
   * @param onCancel        Callback when the player chooses "Keep Completed".
   */
  public showUndoChallengeWarningDialog(
    challengeTitles: string[],
    onConfirm: () => void,
    onCancel: () => void,
  ): void {
    if (this.msOverlayManager && typeof (this.msOverlayManager as any).showUndoChallengeWarningDialog === 'function') {
      (this.msOverlayManager as any).showUndoChallengeWarningDialog(challengeTitles, onConfirm, onCancel);
    } else {
      // No overlay manager (headless/tests): proceed rather than strand undo.
      onConfirm();
    }
  }

  /**
   * Shows the dual-choice incident dialog for a pending choice event
   * (CG-0MTSHG8RP008E128). The presented labels come from the compiled option
   * list; for a two-option node the first option applies the event's stated
   * consequence and the second refuses it and an escalation card may replace
   * it in the deck. Delegates to the overlay manager's showEventChoiceDialog.
   *
   * @param event    The pending choice event (effect deferred).
   * @param onAccept Callback when the player accepts.
   * @param onReject Callback when the player rejects.
   */
  public showEventChoiceDialog(
    event: import('../MainStreetCards').EventCard,
    onAccept: () => void,
    onReject: () => void,
  ): void {
    if (this.msOverlayManager && typeof (this.msOverlayManager as any).showEventChoiceDialog === 'function') {
      (this.msOverlayManager as any).showEventChoiceDialog(event, onAccept, onReject);
    }
  }

  /**
   * Shows the human piggyback decision prompt (F5 of MS-0MUYC47EL005Z69H):
   * join fully (pay the exact 150% charge for a 100% share, no action point)
   * or keep the automatic 50% free-ride. Delegates to the overlay manager's
   * showPiggybackDialog; the join-fully option is hidden when unaffordable.
   *
   * @param info     The exact prompt data (event, charge, affordability,
   *                 100%/50% reward projections).
   * @param onJoin   Called when the player joins fully.
   * @param onKeep   Called when the player keeps the 50% share.
   */
  public showPiggybackDialog(
    info: {
      event: import('../MainStreetCards').EventCard;
      charge: number;
      affordable: boolean;
      fullReward: { coins: number; reputation: number };
      halfReward: { coins: number; reputation: number };
    },
    onJoin: () => void,
    onKeep: () => void,
  ): void {
    if (this.msOverlayManager && typeof (this.msOverlayManager as any).showPiggybackDialog === 'function') {
      (this.msOverlayManager as any).showPiggybackDialog(info, onJoin, onKeep);
    }
  }

  /**
   * Shows the bankruptcy bailout loan offer dialog (MS-0MVPWSBLG006YMBA):
   * one button per presented loan option (each labelled with its principal,
   * per-turn and total repayment and term) plus a Decline action. Delegates to
   * the overlay manager; with no overlay surface (headless/tests) it accepts
   * the model's deterministic default (the AI/headless policy) so a paused
   * turn can never strand.
   *
   * @param model      The presentation model (Phaser-free).
   * @param onAccept   Called with the chosen row's index.
   * @param onDecline  Called when the player declines (the run ends).
   */
  public showLoanOfferDialog(
    model: import('./MainStreetLoanOverlayModel').LoanOfferModel,
    onAccept: (optionIndex: number) => void,
    onDecline: () => void,
  ): void {
    if (this.msOverlayManager && typeof (this.msOverlayManager as any).showLoanOfferDialog === 'function') {
      (this.msOverlayManager as any).showLoanOfferDialog(model, onAccept, onDecline);
      return;
    }
    // No overlay manager (headless/tests): accept the deterministic default
    // rather than strand the paused closing.
    onAccept(model.recommendedIndex);
  }

  /**
   * Shows the loan payoff congratulation dialog (MS-0MW3SN2LK00537GN, parent
   * MS-0MW1ZJDVE000MUID): the seat's final scheduled repayment retired a loan,
   * so the player is congratulated on clearing the debt and told the weekly
   * deduction has stopped. Delegates to the overlay manager's
   * showLoanPayoffDialog; the overlay derives its context from this scene
   * (`replayMode`, the payoff's own `ownerId`, `state.players` and
   * `state.gameResult`) and the copy model's gate decides presentation.
   *
   * With no overlay surface (headless/tests) nothing is presented and the
   * continuation is never invoked: the caller resumes the flow itself, which
   * can never strand. The returned flag is the single source of that decision.
   *
   * @param payoff    The retired loan, as reported on `TurnResult.loanPayoffs`.
   * @param onDismiss Called exactly once when the player dismisses the dialog.
   * @returns Whether the dialog was presented; `false` means nothing was
   *          drawn and the caller must continue the flow (the copy model's gate
   *          suppressed it, or there is no overlay surface).
   */
  public showLoanPayoffDialog(
    payoff: import('../MainStreetLoans').LoanPayoff,
    onDismiss: () => void,
  ): boolean {
    if (this.msOverlayManager && typeof (this.msOverlayManager as any).showLoanPayoffDialog === 'function') {
      return (this.msOverlayManager as any).showLoanPayoffDialog(payoff, onDismiss) === true;
    }
    // No overlay manager (headless/tests): nothing can be shown, and
    // `onDismiss` is not invoked — the caller continues via the `false` result.
    return false;
  }

  /**
   * Shows the Turn Summary dialog (MS-0MVP46AMO002SZUT): the unified tabbed
   * profit/loss statement for the selected player (parent MS-0MW4XULA90002OEY,
   * child MS-0MW5EQHFK005NXXM) — Income and Less: Operating expenses sections
   * with their totals, the Incident and One-off adjustments, an emphasised Net
   * profit/loss bottom line and the supplementary context (reputation/score
   * change, closing balances, businesses owned) — with a primary
   * [ Next Turn ] action and a [ Bank Loan ] affordance whose availability
   * comes from the loans descriptor (MS-0MVXYCICT0051LU7).
   * Delegates to the overlay manager's showTurnSummaryDialog.
   *
   * @param summary          The turn's rendered summary model.
   * @param onNextTurn       Called when the player clicks [ Next Turn ].
   * @param loanDescriptor   Phaser-free loan availability for the acting seat,
   *                          built by the gate from the live state; forwarded
   *                          to the overlay manager unchanged. Optional so
   *                          existing call sites (and a state that cannot
   *                          produce a descriptor) still work.
   * @param onBankLoanAction Invoked once per press of the enabled
   *                          `[ Bank Loan ]` button (MS-0MVXYCJCK006UE62).
   * @param result            The closed turn's result the summary was built
   *                          from; forwarded so the dialog can re-render itself
   *                          from the same result after a mid-game loan
   *                          (MS-0MVXYCKFE000VF76).
   */
  public showTurnSummaryDialog(
    summary: import('./MainStreetTurnSummary').TurnSummary,
    onNextTurn: () => void,
    loanDescriptor?: import('./MainStreetLoanSelectorModel').TurnSummaryLoanDescriptor,
    onBankLoanAction?: () => void,
    result?: Pick<import('../MainStreetEngine').TurnResult, 'turnLedger' | 'incident'>,
  ): void {
    if (this.msOverlayManager && typeof (this.msOverlayManager as any).showTurnSummaryDialog === 'function') {
      (this.msOverlayManager as any).showTurnSummaryDialog(
        summary,
        onNextTurn,
        loanDescriptor,
        onBankLoanAction,
        result,
      );
    } else {
      // No overlay manager (headless/tests): continue the closing rather than
      // strand the turn.
      onNextTurn();
    }
  }

  /**
   * Shows the competitive Turn Summary panel (MS-0MVRNV9Y8008IKGK): the same
   * unified tabbed profit/loss statement as {@link showTurnSummaryDialog}, with
   * one interactive tab per non-eliminated seat (the human `You` tab selected
   * by default) plus a primary [ Next Turn ] action and a descriptor-driven
   * [ Bank Loan ] affordance keyed to the human seat (MS-0MW4YUHOU00474HZ).
   * Delegates to the overlay manager's showCompetitiveTurnSummaryDialog.
   *
   * @param summary          The per-seat model built from the round ledger
   *                          (its `humanSeatId`/`loanDescriptor` drive the
   *                          button).
   * @param onNextTurn       Called when the player clicks [ Next Turn ] — the
   *                          shared day advances only then.
   * @param onBankLoanAction Per-seat loans seam, invoked with the human seat
   *                          id per press of the enabled [ Bank Loan ].
   * @param result           The closed round's result, so the panel can
   *                          re-render the same `TurnResult` after a take.
   */
  public showCompetitiveTurnSummaryDialog(
    summary: import('./MainStreetTurnSummary').CompetitiveTurnSummary,
    onNextTurn: () => void,
    onBankLoanAction?: (seatId?: number) => void,
    result?: Pick<import('../MainStreetEngine').TurnResult, 'playerRoundLedger'> & {
      incident?: import('../MainStreetEngine').TurnResult['incident'];
    },
  ): void {
    if (this.msOverlayManager && typeof (this.msOverlayManager as any).showCompetitiveTurnSummaryDialog === 'function') {
      (this.msOverlayManager as any).showCompetitiveTurnSummaryDialog(
        summary,
        onNextTurn,
        onBankLoanAction,
        result,
      );
    } else {
      // No overlay manager (headless/tests): continue the shared day rather
      // than strand it.
      onNextTurn();
    }
  }

  /**
   * Shows the storyline journal overlay (MS-0MUMP97LQ006PP1D): past storyline
   * choices and outcomes, or a sensible empty state. Delegates to the overlay
   * manager's showStorylineJournalDialog.
   */
  public showStorylineJournal(): void {
    if (this.msOverlayManager && typeof (this.msOverlayManager as any).showStorylineJournalDialog === 'function') {
      (this.msOverlayManager as any).showStorylineJournalDialog();
    }
  }

  /**
   * Shows the Company Roster overlay (MS-0MWC1T8K2000DWZA): the management-company
   * team with each member's role, effective salary and the team total, plus the
   * lay-off controls. Delegates to the overlay manager's
   * `showCompanyRosterDialog`.
   */
  public showCompanyRoster(): void {
    if (this.msOverlayManager && typeof (this.msOverlayManager as any).showCompanyRosterDialog === 'function') {
      (this.msOverlayManager as any).showCompanyRosterDialog();
    }
  }

  /**
   * Shows the Card Packs overlay (F9 / CG-0MUZIS4KZ003R1HP): the installed
   * card packs with their lock state and enable/disable controls. Delegates to
   * the overlay manager's showCardPacksDialog.
   */
  public showCardPacks(): void {
    if (this.msOverlayManager && typeof (this.msOverlayManager as any).showCardPacksDialog === 'function') {
      (this.msOverlayManager as any).showCardPacksDialog();
    }
  }

  // ── Tutorial Flow (Milestone 5 action-gated) ────────────
  public confirmTutorialStep(...args: any[]): any {
    return (this.msLifecycleManager as any).confirmTutorialStep.apply(this.msLifecycleManager, args);
  }
  public exitTutorialFlow(...args: any[]): any {
    return (this.msLifecycleManager as any).exitTutorialFlow.apply(this.msLifecycleManager, args);
  }
  public showTutorialStepOverlay(...args: any[]): any {
    return (this.msLifecycleManager as any).showTutorialStepOverlay.apply(this.msLifecycleManager, args);
  }
}

/**
 * Catalogue metadata for the Game Selector. The GAME_INFO convention
 * (see scripts/vite-game-discovery-plugin.ts) lets a distribution
 * build its game catalogue from config presets instead of hardcoded
 * imports in main.ts.
 */
export const GAME_INFO = {
  sceneKey: 'MainStreetScene',
  title: 'Main Street',
  description:
    'Single-player tableau builder. Purchase businesses, place them along a 10-slot street for synergy bonuses, manage coins and reputation, and build the highest-scoring Main Street — no turn limit (games end via score threshold, bankruptcy, or reputation collapse).',
  thumbnail: 'games/main-street/thumbnail',
} as const;
