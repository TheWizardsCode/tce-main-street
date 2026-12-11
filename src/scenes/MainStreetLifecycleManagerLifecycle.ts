/**
 * Main Street: Scene Lifecycle
 *
 * Phaser preload/create wiring and resize handling.
 *
 * Import graph: depends only on `MainStreetLifecycleManagerContext` (type).
 *
 * @module
 */

import { SaveLoadStore, UndoRedoManager, markSceneInvalid, markSceneValid } from '@core-engine';
import type { Command } from '@core-engine';
import { ContextMenuSceneController, TooltipManager, createSingleSelectionManager } from '@ui';
import type { HelpSection } from '@ui';
import { dispatchContextMenuAction } from '../MainStreetContextMenu';
import { getEndTurnKeybind } from '@ui/SettingsStore';
import { DIFFICULTY_NAMES } from '../MainStreetDifficulty';
import { buildMainStreetHelpContent, helpContentConfigFor, SYNERGY_HELP_ICONS } from '../MainStreetHelpContent';
import { createMainStreetCheckpointManager, saveCampaignProgress } from '../MainStreetSaveLoad';
import { setupMainStreetGame, bindActivityLogFeed } from '../MainStreetState';
import { MainStreetTranscriptRecorder, setMainStreetRecorder } from '../MainStreetTranscript';
import { createTutorialControllerState, startTutorial } from '../TutorialFlow';
import type { TutorialControllerState } from '../TutorialFlow';
import { createTutorialScenario } from '../TutorialScenario';
import { BrowserLocalStorageAdapter, loadTutorialState, rearmBankingHintForNewGame, saveTutorialState, updateTutorialStatus } from '../TutorialState';
import { MainStreetAnimator } from './MainStreetAnimator';
import { BG_COLOR, SFX_KEYS } from './MainStreetConstants';
import { MainStreetInputManager } from './MainStreetInputManager';
import type { MainStreetLifecycleManagerContext } from './MainStreetLifecycleManagerContext';
import { MainStreetOverlayContent } from './MainStreetOverlayContent';
import { MainStreetPedestrians } from './MainStreetPedestrians';
import { celebrateChallengeIds } from './MainStreetChallengeCelebration';
import { MainStreetRenderer } from './MainStreetRenderer';
import { MainStreetSvgTextureManager } from './MainStreetSvgTextureManager';
import { MainStreetTurnController } from './MainStreetTurnController';
import { MainStreetTutorialHints } from './MainStreetTutorialHints';
import { StatsOverlay } from './StatsOverlay';
import { TutorialOfferModal } from './TutorialOfferModal';
import { MainStreetNewGameOverlay, resetNewGameSelectionFlag } from './MainStreetNewGameOverlay';
import {
  bootstrapMainStreetCardPacks,
  isMainStreetCardPacksBootstrapped,
} from '../MainStreetCardPacks';
import { readContentDirFromWindow } from '@ui/game-plugin-boot';

export function preload(lmCtx: MainStreetLifecycleManagerContext): void {

    const s = lmCtx.scene;
    // Canonical card size for Main Street market placeholder (140x80)
    try {
      // Load placeholder as an image to avoid Phaser's SVGFile XML parsing in some environments.
      // Phaser's svg loader parses and manipulates the SVG XML during onProcess which
      // can cause DOMParser issues in headless/browser test harnesses. We therefore
      // load the SVG via the image loader which treats it as an image resource.
      s.load.image('ms_placeholder_card', 'assets/games/main-street/svg/placeholder-card.svg');

      // Preload Main Street audio assets (small, CC0-generated SFX and a short loop)
      // Audio keys are namespace-scoped with 'main-street' for collision protection.
      try {
        const ns = 'main-street';
        const audioDir = 'assets/games/main-street/audio';
        s.load.audio(`${ns}:${SFX_KEYS.DEAL}`, `${audioDir}/deal.wav`);
        s.load.audio(`${ns}:${SFX_KEYS.MOVE_LOOP}`, `${audioDir}/deal.wav`);
        s.load.audio(`${ns}:${SFX_KEYS.PLACE}`, `${audioDir}/place.wav`);
        s.load.audio(`${ns}:${SFX_KEYS.DISCARD}`, `${audioDir}/discard.wav`);
        s.load.audio(`${ns}:${SFX_KEYS.COIN_POP}`, `${audioDir}/coin-pop.wav`);
        s.load.audio(`${ns}:${SFX_KEYS.CLICK}`, `${audioDir}/click.wav`);
        s.load.audio(`${ns}:${SFX_KEYS.BG_LOOP}`, `${audioDir}/loop.wav`);
        s.load.audio(`${ns}:${SFX_KEYS.BUSINESS_START}`, `${audioDir}/deal.wav`);
        s.load.audio(`${ns}:${SFX_KEYS.BUSINESS_END}`, `${audioDir}/place.wav`);
        s.load.audio(`${ns}:${SFX_KEYS.UPGRADE_START}`, `${audioDir}/click.wav`);
        s.load.audio(`${ns}:${SFX_KEYS.UPGRADE_END}`, `${audioDir}/place.wav`);
        s.load.audio(`${ns}:${SFX_KEYS.EVENT_CHEER}`, `${audioDir}/coin-pop.wav`);
        s.load.audio(`${ns}:${SFX_KEYS.INCOME_POSITIVE}`, `${audioDir}/coin-pop.wav`);
        s.load.audio(`${ns}:${SFX_KEYS.INCOME_NEGATIVE}`, `${audioDir}/discard.wav`);
        s.load.audio(`${ns}:${SFX_KEYS.INCOME_NEUTRAL}`, `${audioDir}/click.wav`);
        s.load.audio(`${ns}:${SFX_KEYS.CELEBRATE}`, `${audioDir}/coin-pop.wav`);
        // Illegal-move feedback (drag veto / invalid drop): the shared
        // illegal-move WAV lives in the default audio dir (not the game
        // audio dir). Load it under BOTH the namespace-scoped key (for the
        // SoundManager) and the raw COMMON key (played by safePlaySound /
        // shakeIllegalMove) — same pattern as Beleaguered Castle.
        s.load.audio(`${ns}:${SFX_KEYS.ILLEGAL_MOVE}`, 'assets/audio/default/illegal-move.wav');
        s.load.audio(SFX_KEYS.ILLEGAL_MOVE, 'assets/audio/default/illegal-move.wav');
        // Game-over fanfare/sting: the default game-win / game-lost WAVs
        // live in the shared default audio dir (same pattern as
        // ILLEGAL_MOVE above — convention keys per docs/SFX_CONVENTION.md).
        s.load.audio(`${ns}:${SFX_KEYS.GAME_WIN}`, 'assets/audio/default/game-win.wav');
        s.load.audio(`${ns}:${SFX_KEYS.GAME_LOST}`, 'assets/audio/default/game-lost.wav');
      } catch (e) {
        // Some test environments may lack an audio loader; ignore preload failures
      }

      // Fetch all per-card SVG assets as text for dynamic rasterisation at display size.
      // We do not pre-load them as textures - we lazily rasterise them at exact pixel
      // dimensions needed for crisp rendering on the current screen/DPR.
      s.msSvgTextureManager = s.msSvgTextureManager ?? new MainStreetSvgTextureManager(s);
      s.msSvgTextureManager.loadCardSvgSources();

      // Preload small SVG icons used by the generator/help panel so the HelpPanel
      // can display them in the sidebar. Use image loader to avoid DOM parsing
      // differences in headless/test environments.
      try {
        const icons = ['food','culture','commerce','service','entertainment','stats'];
        const iconsDir = 'assets/games/main-street/svg/icons';
        
        for (const k of icons) {
          s.load.image(`ms-icon-${k}`, `${iconsDir}/ms-icon-${k}.svg`);
        }
      } catch (e) {
        // ignore icon preload failures in constrained environments
      }
    } catch (e) {
      // If svg loader is unavailable in the current environment, ignore
      console.debug('[MS] preload: svg load failed', e);
    }
  
}

export function create(lmCtx: MainStreetLifecycleManagerContext): void {
    const s = lmCtx.scene;

    // Card packs (F9 / CG-0MUZIS4KZ003R1HP): when the launcher starts this
    // scene directly (the game's own `main.ts` did not run), discover the
    // installed packs and only then set the game up, so the first deal can
    // include pack cards. This blocking path is the Electron content-directory
    // case; it keeps the pre-existing behaviour byte-for-byte unchanged.
    if (shouldBlockOnPackDiscovery(s)) {
      void bootstrapMainStreetCardPacks().then(
        () => createScene(lmCtx),
        () => createScene(lmCtx),
      );
      return;
    }

    // Every other path (a plain browser, or an already-bootstrapped process)
    // sets the game up **synchronously** and, in the browser, discovers the
    // build-time bundled pack in the background. The bundled pack is gated, so
    // its cards stay out of play until it is unlocked and enabled, and the
    // synchronous scene contract relied on across the suite is preserved.
    createScene(lmCtx);
    if (shouldDiscoverBundledPacks(s)) {
      void bootstrapMainStreetCardPacks();
    }
}

/**
 * Whether the scene must await pack discovery before setting up.
 *
 * True only when the launcher supplied a content directory (Electron) and the
 * process has not already bootstrapped: there the first deal must include the
 * installed pack cards, so setup waits for discovery. The browser path has no
 * content directory and uses the non-blocking bundled fallback instead.
 */
function shouldBlockOnPackDiscovery(s: MainStreetLifecycleManagerContext['scene']): boolean {
    if (s?.replayMode) return false;
    if (isMainStreetCardPacksBootstrapped()) return false;
    try {
      return Boolean(readContentDirFromWindow());
    } catch {
      return false;
    }
}

/**
 * Whether the browser path should discover the bundled pack in the background.
 *
 * The complement of {@link shouldBlockOnPackDiscovery}: no launcher content
 * directory, not a replay, and not already bootstrapped.
 */
function shouldDiscoverBundledPacks(s: MainStreetLifecycleManagerContext['scene']): boolean {
    if (s?.replayMode) return false;
    if (isMainStreetCardPacksBootstrapped()) return false;
    try {
      return !readContentDirFromWindow();
    } catch {
      // No window (headless): treat as the browser path.
      return true;
    }
}

function createScene(lmCtx: MainStreetLifecycleManagerContext): void {

    const s = lmCtx.scene;
    markSceneValid(s);
    s.cameras.main.setBackgroundColor(BG_COLOR);

    // Ensure placeholder texture exists. Some test environments have trouble
    // loading SVGs as images. Generate a simple placeholder texture at runtime
    // if it's not already present in the Texture Manager.
    try {
      if (!s.textures.exists('ms_placeholder_card')) {
        const g = s.add.graphics();
        // Background
        g.fillStyle(0xf5efe6, 1);
        g.fillRoundedRect(0, 0, 140, 80, 6);
        g.lineStyle(2, 0xc8b79a, 1);
        g.strokeRoundedRect(0, 0, 140, 80, 6);
        // Badge circle
        g.fillStyle(0xe0c7a0, 1);
        g.fillCircle(118, 56, 12);
        // Render into texture
        g.generateTexture('ms_placeholder_card', 140, 80);
        g.destroy();
      }
    } catch (e) {
      // Non-fatal: if texture generation fails let the scene continue
      // and fall back to colored rectangles.
      console.debug('[MS] placeholder generation failed', e);
    }

    // Initialize helpers needed during reset and early lifecycle callbacks
    s.msAnimator = new MainStreetAnimator(s);
    s.msTurnController = new MainStreetTurnController(s);
    s.msOverlayManager = new MainStreetOverlayContent(s);
    s.msInputManager = new MainStreetInputManager(s);
    s.msSvgTextureManager = new MainStreetSvgTextureManager(s);
    // Ambient pedestrian layer (MS-0MUYGFW7T00579Z1). Constructed here (pre-reset
    // helpers) and again after the UI scaffolding below; the later assignment is
    // the live layer. Lifecycle/attach contract:
    // docs/game/ux-visual-audio.md § "Ambient street pedestrians (reputation
    // crowd)" (MS-0MVRMI1EQ002I24K).
    s.msPedestrians = new MainStreetPedestrians(s);

    // Reset
    // Bump the restart generation first: async callbacks captured by the
    // previous generation (game-over stats charts, the campaign-progress
    // presentation path) compare against it to detect the restart and discard
    // their result, so they cannot resurrect stale overlay content
    // (MS-0MW6H5R340033GJJ).
    s.sceneRestartGeneration = (s.sceneRestartGeneration ?? 0) + 1;
    s.uiPhase = 'idle';
    s.pendingBusinessCard = null;
    // Reset new-game selection flag so the mode selector reappears on
    // scene restart (e.g. "Play Again" after game-over) — MS-0MUTTVR5K002ZDUP.
    resetNewGameSelectionFlag(s);
    // Staff applicant render state (CG-0MSTOATDU006UGAX): destroy the
    // overlay rather than just dropping the reference, so a game restart
    // does not leak orphaned game objects.
    (s as any).applicantAnimating = false;
    (s as any).clearApplicantOverlay?.();
    s.overlayObjects = [];
    s.previousCoins = null;
    s.previousReputation = null;
    s.displayedCoins = null;
    s.displayedReputation = null;
    s.displayedIncomeCounted = false;
    s.hudCoinText = null;
    s.hudRepText = null;
    s.pendingBusinessSourceIndex = null;
    s.transferAnimationCount = 0;
    s.cleanupTransferAnimations();
    s.hiddenTransferSourceCardIds.clear();

    s.marketSelectionByCardId.clear();
    s.selectedMarketCardId = null;
    s.marketSelectionManager?.destroy();
    s.marketSelectionManager = createSingleSelectionManager(s);

    // Reset activity-log panel state in case this scene instance is restarted.
    // Phaser reuses the scene instance across `scene.restart()` / `scene.start()`
    // and state replacements, so every log field — including the deferral gate —
    // must be reset here. A `logDeferredUntilPhaseComplete` left set would keep
    // `refreshLog` early-returning and leave the Activity Log blank for the rest
    // of the session (MS-0MV14JDUG000E1V6).
    s.logScrollOffset = 0;
    s.logMaxScroll = 0;
    s.logTotalContentH = 0;
    s.logAutoScroll = true;
    s.logPrevEntryCount = 0;
    s.logDeferredUntilPhaseComplete = false;
    // The view filter is session-only state: reset to All on every scene
    // creation / new game and never persisted to save data (epic
    // MS-0MW1ZGM1F0010DQW). `logPrevFilter` follows so the first refresh
    // after a restart does not see a spurious filter change.
    s.logFilter = 'all';
    s.logPrevFilter = 'all';

    s.detectReplayMode();
    s.initEventSystem();
    // Feed the Activity Log through the Game Events channel
    // (MS-0MW1ZHBPK006M8YS): `addLog(...)` emits a typed `activity-log` event
    // when this scene's emitter is live, and this subscriber is the single
    // writer of `state.activityLog`. It resolves `s.state` at emit time so
    // in-place state replacement (competitive new game, save load, tutorial
    // start, difficulty change) still appends to the current state. Runs once
    // per emitter creation — `initEventSystem` builds a fresh emitter on every
    // scene start/restart, and shutdownBase removes its listeners.
    bindActivityLogFeed(s.gameEvents, () => s.state);
    s.initHUDContainer();
    s.initMenuButton();

    // Sound (re-use existing audio assets)
    // Register Main Street SFX and map common events to logical sound keys.
    // The mapping uses common engine events; scenes can emit these events
    // via `s.gameEvents.emit(...)` to trigger audio feedback.
    const mapping = {
      'ui-interaction': SFX_KEYS.CLICK,
      'card-drawn': SFX_KEYS.DEAL,
      'card:placed': SFX_KEYS.PLACE,
      'card-discarded': SFX_KEYS.DISCARD,
      // income-gained is emitted when coins are earned; mapped to dedicated positive sound
      'income-gained': SFX_KEYS.INCOME_POSITIVE,
    } as const;

    // ToneForge synth is **opt-in by default** (MS-0MV76P7BN00164RF): the scene
    // boots on the WAV/Phaser path. It neither attaches a synth player nor
    // fetches the runtime module here — enabling synthesis from the dev-only
    // ToneForge debug tool lazily loads + attaches the module instead, and
    // disabling detaches with the WAV fallback intact.
    s.initSoundSystem(Object.values(SFX_KEYS), mapping, {
      namespace: 'main-street',
    });

    // UI scaffolding
    s.msRenderer = new MainStreetRenderer(s);
    s.msAnimator = new MainStreetAnimator(s);
    s.msTurnController = new MainStreetTurnController(s);
    s.msOverlayManager = new MainStreetOverlayContent(s);
    // Staff Pile click → Company Roster (MS-0MWC9PDQY003O0XQ). The pile hands
    // off to the scene entry point through the renderer context; it carries no
    // roster logic of its own.
    s.msRenderer.onOpenCompanyRoster = () => s.showCompanyRoster();
    s.msInputManager = new MainStreetInputManager(s);
    s.msSvgTextureManager = new MainStreetSvgTextureManager(s);
    // Live ambient pedestrian layer (MS-0MUYGFW7T00579Z1): keep this second
    // assignment — `refreshHud()` reconciles the population through this
    // instance and `refreshStreetGrid()` re-attaches it last. Contract:
    // docs/game/ux-visual-audio.md § "Ambient street pedestrians (reputation
    // crowd)" (MS-0MVRMI1EQ002I24K).
    s.msPedestrians = new MainStreetPedestrians(s);
    s.layout = s.computeLayout();
    s.svgDebugEnabled = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('msSvgDebug') === '1';

    // Create tutorial overlay manager early so it's available to any async
    // callbacks (campaign load) that may want to auto-show the tutorial.
    try {
      (s as any).tutorialOverlay = new MainStreetTutorialHints(s, () => {
        try {
          // On tutorial overlay completion, persist tutorial completion state
          const tutorialState = loadTutorialState(new BrowserLocalStorageAdapter());
          const updated = updateTutorialStatus(tutorialState, 'completed');
          void saveTutorialState(new BrowserLocalStorageAdapter(), updated);
          if (s.campaign) {
            s.campaign.tutorialSeen = true;
            if (s.saveStore) {
              void saveCampaignProgress(s.saveStore, s.campaign).catch(() => {});
            }
          }
        } catch (_) { /* ignore */ }
      });
    } catch (e) {
      // Ignore if DOM environment is unavailable (tests)
      /* keep silent on creation failure */
    }

    // Game setup -- load campaign for tier-filtered deck building
    s.saveStore = new SaveLoadStore();
    s.checkpointManager = createMainStreetCheckpointManager(s.saveStore);

    // Wire checkpoint callbacks to the turn controller
    s.msTurnController.onSaveCheckpoint = () => {
      if (s.state) {
        // Capture the live camera (zoom/pan) into the state before serialising
        // (CG-0MTH9OWF2002YQQ3).
        s.syncStreetCameraToState?.();
        s.checkpointManager.save(s.state).catch((_err: unknown) => {
          console.warn('[MainStreet] Failed to save checkpoint:', _err);
        });
      }
    };
    s.msTurnController.onGameEnd = () => {
      s.checkpointManager.clear().catch((_err: unknown) => {
        console.warn('[MainStreet] Failed to clear checkpoint:', _err);
      });
    };

    lmCtx.loadCampaignAndSetup();

    // Undo/Redo manager (per-scene)
    s.undoManager = new UndoRedoManager();

    // Wrap execute() so every command dispatch site — which calls
    // `s.undoManager.execute(cmd)` — fires the immediate challenge
    // celebration for any challenge the command completed
    // (CG-0MU8MZBV4007HF1Q). The command layer records completed IDs on
    // `state._newlyCompletedThisAction`; the wrapper celebrates and clears
    // them. Deduped against `s.celebratedChallengeIds`.
    {
      const undoManager = s.undoManager;
      const originalExecute = undoManager.execute.bind(undoManager);
      undoManager.execute = (cmd: Command) => {
        originalExecute(cmd);
        const completed: string[] = s.state?._newlyCompletedThisAction ?? [];
        if (completed.length > 0) {
          celebrateChallengeIds(s, completed);
          s.state._newlyCompletedThisAction = [];
        }
      };
    }

    // Transcript recorder (optional) — attach global recorder so other modules
    // (AI, Monte Carlo runner) can emit events without direct wiring.
    try {
      const initialSnapshot = {
        seed: s.state.seed ?? null,
        snapshotAtTurn: s.state.turn,
        // Calendar anchor so transcript events can be stamped with week/year
        // (CG-0MTT0K9RX0004QTE, Feature 6 AC4).
        week: s.state.week ?? 1,
        year: s.state.year ?? 1,
      };
      const recorder = new MainStreetTranscriptRecorder(initialSnapshot);
      setMainStreetRecorder(recorder);
    } catch (_) {
      // ignore if recorder cannot be created
    }

    // Prewarm SVG textures once all SVG sources are loaded.
    // Until then the scene uses fallback cards; then we refresh with SVG textures.
    void s.cardSvgLoadPromise
      .then(() => s.prewarmVisibleCardTextures())
      .then(() => {
        try {
          if (s && s.hudContainer && (s as any).game?.renderer) {
            s.refreshAll();
          }
        } catch {
          // Ignore errors - scene may have been destroyed
        }
      });
    s.createHeader();
    s.createContainers();
    // Street-map camera (CG-0MTH9OVMC001V44E): install the viewport mask and
    // register the always-available zoom/pan controls once the street
    // container exists.
    s.initStreetCamera();
    s.initSvgDebugOverlay();

    s.scale.off(Phaser.Scale.Events.RESIZE, s.handleResize, s);
    s.scale.on(Phaser.Scale.Events.RESIZE, s.handleResize, s);

    // Help panel (Milestone 5: PRD-required sections). The copy lives in the
    // Phaser-free `MainStreetHelpContent` module so the content tests assert
    // the same strings the panel renders (test-review C5).
    // The help panel's "Reach N points to win" copy is built from the live
    // state so it states the effective win threshold the engine awards the
    // win at: base / playerCount, rounded to the nearest 50, in competitive
    // play (MS-0MUZK652V001L71C).
    const helpSections: HelpSection[] = buildMainStreetHelpContent(helpContentConfigFor(s.state)).map((section) => {
      if (section.synergyParagraph !== undefined) {
        const paragraph = section.synergyParagraph;
        return {
          heading: section.heading,
          render: (scene, container, x, y, maxWidth) => {
            const paraStyle: Phaser.Types.GameObjects.Text.TextStyle = {
              fontSize: '14px',
              color: '#dddddd',
              fontFamily: 'Arial, sans-serif',
              lineSpacing: 2,
              wordWrap: { width: Math.max(80, maxWidth || 260), useAdvancedWrap: true } as any,
            };

            const para = scene.add.text(x, y, paragraph, paraStyle);
            para.setOrigin(0, 0);
            container.add(para);

            let cy = y + para.height + 12;

            const iconSize = 16;
            const gapY = 8;
            const labelXOffset = iconSize + 8;
            const labelStyle: Phaser.Types.GameObjects.Text.TextStyle = {
              fontSize: '14px',
              color: '#dddddd',
              fontFamily: 'Arial, sans-serif',
              lineSpacing: 2,
              wordWrap: { width: Math.max(40, (maxWidth || 120) - labelXOffset), useAdvancedWrap: true } as any,
            };

            for (const t of SYNERGY_HELP_ICONS) {
              const img = scene.add.image(x, cy, t.key).setOrigin(0, 0);
              img.setDisplaySize(iconSize, iconSize);
              container.add(img);
              const label = scene.add.text(x + labelXOffset, cy, t.label, labelStyle);
              label.setOrigin(0, 0);
              container.add(label);
              const rowH = Math.max(iconSize, label.height);
              cy += rowH + gapY;
            }

            return cy - y;
          },
        };
      }
      return { heading: section.heading, body: section.body };
    });
    s.initHelpPanel(helpSections);
    // Note: The help button gating for the removed "Help + Hint Tools" step (old T10)
    // has been removed. The tutorial no longer has an open-help action step.
    // The HelpPanel toggle no longer needs tutorial intercept.
    // Provide the ordered difficulty names so the Settings panel can render a selector.
    s.initSettingsPanel(DIFFICULTY_NAMES, 'Medium');
    // Drag-and-drop buy-to-slot (business cards → street slots): wire the
    // reusable core-engine drag-drop module after the settings panel exists
    // (reads reducedMotion) and before the first startTurnPhase refresh.
    try {
      s.msTurnController.initDragDrop();
    } catch (e) {
      // Non-fatal: if input is unavailable (headless tests) drag is skipped.
      console.debug('[MS] initDragDrop skipped', e);
    }
    // Listen for difficulty changes and restart the game with the new difficulty
    if (typeof window !== 'undefined') {
      const difficultyChangeHandler = (ev: Event) => {
        const detail = (ev as CustomEvent).detail;
        const newDifficulty = detail?.difficulty as string | undefined;
        if (!newDifficulty || !DIFFICULTY_NAMES.includes(newDifficulty as any)) return;
        if (newDifficulty === s.selectedDifficulty) return;
        s.selectedDifficulty = newDifficulty as any;
        // Clear any checkpoint from the previous difficulty
        try { s.checkpointManager?.clear().catch(() => {}); } catch { /* ignore */ }
        // Create a fresh game with the new difficulty
        s.state = setupMainStreetGame({
          difficulty: s.selectedDifficulty,
          unlockedCardIds: s.campaign?.unlockedCardIds,
        });
        s.startTurnPhase();
        s.refreshAll();
      };
      window.addEventListener('tce:difficulty-changed', difficultyChangeHandler);
      s.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
        window.removeEventListener('tce:difficulty-changed', difficultyChangeHandler);
      });
    }
    s.initUndoRedoButtons(
      () => s.performUndo(),
      () => s.performRedo(),
    );
    // Both stacks are empty at boot, so start the buttons in their disabled
    // visual state instead of the enabled-by-default look (CG-0MT5Y4DL8000AKKZ).
    s.refreshUndoRedoButtons(s.undoManager.canUndo(), s.undoManager.canRedo());
    if (!s.replayMode) {
      s.tooltipManager = new TooltipManager(s, s.settingsPanel);
    }
    // Right-click context menu (MS-0MX5AGGUI0080HVB + MS-0MX5AGHG7002E19K):
    // the shared engine controller owns the canvas-scoped native-menu
    // suppression, the DOM overlay and the event-time request. Created in
    // every mode so playback never shows the browser menu over the canvas.
    // The action handler dispatches a chosen market-row entry through the same
    // turn-controller seams the left click uses (MS-0MX5AGI2W004EJ4H): no rule
    // or command is duplicated, so state, undo, transcript, animation and
    // rejection feedback are identical to the equivalent click. The event-time
    // target is mirrored on the scene by `showCardContextMenuAt`.
    try {
      s.contextMenuController = new ContextMenuSceneController({
        dismissTooltip: () => {
          try { s.tooltipManager?.hide(); } catch { /* presentation-only */ }
        },
        onAction: (action) => {
          const target = s.lastContextMenuTarget;
          if (!target) return;
          try { dispatchContextMenuAction(action, target, s); } catch { /* presentation-only */ }
        },
      });
      s.contextMenuController.attach(s.game?.canvas ?? null);
    } catch (_) {
      // Presentation-only: a missing canvas must never block scene creation.
    }

    // Create the pre-game "New Game" mode selector (MS-0MUTU8INS009MRR1).
    // It is shown by showTutorialOfferOrDeferredBanner as the **second**
    // blocking boot modal, after the tutorial offer has been answered (skipped)
    // or when the offer is ineligible (MS-0MV0319OC002H15F).
    try {
      (s as any).newGameOverlay = new MainStreetNewGameOverlay(s);
    } catch (_) { /* ignore if overlay cannot be created (headless) */ }

    // Create tutorial offer modal for first-launch onboarding (Milestone 5).
    // The modal shows before free turn interactions begin and blocks input
    // until the player starts or skips the tutorial.
    try {
      (s as any).tutorialOfferModal = new TutorialOfferModal(
        s,
        new BrowserLocalStorageAdapter(),
        {
          onStartTutorial: () => {
            try {
              // ── Banking hint re-arm (MS-0MV79JQ4H003E6BH) ────────
              // A freshly started tutorial is a new playthrough: clear the
              // persisted one-shot `bankingHintShownAt` so the player is
              // taught the lesson again on this run's first bank, even in a
              // browser that saw it in an earlier game.
              try {
                const ts = loadTutorialState(new BrowserLocalStorageAdapter());
                void saveTutorialState(new BrowserLocalStorageAdapter(), rearmBankingHintForNewGame(ts));
              } catch (_) { /* hint re-arm must never block the tutorial */ }
              // ── Tutorial Scenario Setup ──────────────────────
              // When the tutorial starts, create the game state using the
              // explicit TutorialScenario system instead of seed-based
              // shuffling. This guarantees exactly which cards appear in
              // the market and incident deck, independent of deck
              // composition. The tutorial always uses Easy difficulty
              // (1000 starting coins after CG-0MSP26Q5N002EH8P re-tune, 500
              // starting reputation); the scenario overrides the coin
              // budget to 1200 for the tutorial's fixed buy plan.
              //
              // The scenario system uses the STANDARD_TUTORIAL_SCENARIO
              // definition which references only Tier-1 cards, ensuring
              // all requiredCardId values in TutorialFlow.ts resolve.
              s.selectedDifficulty = 'Easy';
              s.state = createTutorialScenario();
              // Re-initialize the transcript recorder with the new seed
              try {
                const { MainStreetTranscriptRecorder, setMainStreetRecorder } = require('../MainStreetTranscript');
                const initialSnapshot = {
                  seed: s.state.seed,
                  snapshotAtTurn: s.state.turn,
                  week: s.state.week ?? 1,
                  year: s.state.year ?? 1,
                };
                const recorder = new MainStreetTranscriptRecorder(initialSnapshot);
                setMainStreetRecorder(recorder);
              } catch (_) { /* ignore */ }
              // Start the day phase so the market populates — suppress the
              // day-banner because the tutorial overlays carry the guidance
              // (the banner was already deferred at boot). Clear the deferred
              // flag since we are not going to play the deferred banner.
              s.deferredWeekBanner = false;
              s.startTurnPhase(false, true);
              // Start the action-gated tutorial flow (T1-T25)
              const controller = (s as any).tutorialController as TutorialControllerState | undefined;
              if (controller) {
                Object.assign(s, { tutorialController: startTutorial(controller) });
                // Show the first tutorial step overlay
                (s as any).showTutorialStepOverlay?.();
              }
            } catch (_) { /* ignore */ }
          },
          onSkip: () => {
            // Tutorial offer skipped: present the New Game mode selector
            // next. The deferred day-banner plays once the player confirms a
            // mode (see showNewGameSelector), so it still fires exactly once
            // and only after the player has committed to playing
            // (MS-0MV0319OC002H15F).
            lmCtx.showNewGameSelector();
          },
        },
      );
    } catch (_) {
      // Ignore if DOM environment is unavailable (tests)
    }

    // Initialize the action-gated tutorial controller state
    (s as any).tutorialController = createTutorialControllerState();

    // Create the stats overlay (slide-in panel for player statistics)
    try {
      (s as any).statsOverlay = new StatsOverlay(s);
    } catch (_) {
      // Ignore if DOM environment is unavailable (tests)
    }

    // Note: tce:play-tutorial and tce:replay-tutorial event listeners have been
    // removed. The unified tutorial system uses the TutorialOfferModal (guided
    // mode for first-time players) and the reference-mode replay button in
    // Settings has been removed. Tutorial completion persists via the
    // tutorial overlay's onComplete callback and the LifecycleManager's
    // the tutorial overlay's onComplete callback, which persists
    // completion only after all 13 steps are finished.


    // Global keyboard handler for End Turn (configurable via Settings)
    const endTurnKeyHandler = (ev: KeyboardEvent) => {
      try {
        if (s.replayMode) return;
        const bound = getEndTurnKeybind((window as any).localStorage);
        if (!bound) return;
        if (ev.key !== bound) return;
        // Guard: overlays/panels open
        const overlayOpen = Array.isArray(s.overlayObjects) && s.overlayObjects.length > 0;
        if (overlayOpen) return;
        if ((s as any).helpPanel?.isOpen) return;
        if ((s as any).settingsPanel?.isOpen) return;
        if ((s as any).statsOverlay?.isOpen) return;
        if (s.uiPhase !== 'market') return;
        // Trigger end turn via canonical path
        s.endTurn();
      } catch (e) {
        // ignore runtime errors in key handler
      }
    };

    if (s.input && s.input.keyboard) {
      s.input.keyboard.on('keydown', endTurnKeyHandler);
    } else if (typeof window !== 'undefined') {
      window.addEventListener('keydown', endTurnKeyHandler as EventListener);
    }

    // Global keyboard handler: Escape cancels an in-progress hand-card
    // targeting phase (placing-from-hand / placing-business), returning to the
    // market phase (CG-0MT3IYSRL001VVUP). Same overlay guards as End Turn so an
    // open dialog keeps priority.
    const escapeKeyHandler = (ev: KeyboardEvent) => {
      try {
        if (s.replayMode) return;
        if (ev.key !== 'Escape') return;
        const overlayOpen = Array.isArray(s.overlayObjects) && s.overlayObjects.length > 0;
        if (overlayOpen) return;
        if ((s as any).helpPanel?.isOpen) return;
        if ((s as any).settingsPanel?.isOpen) return;
        if ((s as any).statsOverlay?.isOpen) return;
        s.msTurnController?.cancelPendingPlacement?.();
      } catch (_) {
        // ignore runtime errors in key handler
      }
    };

    if (s.input && s.input.keyboard) {
      s.input.keyboard.on('keydown', escapeKeyHandler);
    } else if (typeof window !== 'undefined') {
      window.addEventListener('keydown', escapeKeyHandler as EventListener);
    }

    s.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      markSceneInvalid(s);
      // Release the renderer-aware clips. Under WebGL their mask Graphics is
      // deliberately off the display list (the Mask filter renders it), so
      // the scene teardown would not otherwise dispose of it.
      try {
        s.streetMapClip?.destroy();
        s.logContentClip?.destroy();
      } catch (_) { /* presentation-only */ }
      s.streetMapClip = null;
      s.streetMapMaskGraphics = null;
      s.logContentClip = null;
      s.logMaskGraphics = null;
      s.logContentMask = null;
      s.cleanupTransferAnimations();
      // Tear down the drag-drop manager (removes its scene input listeners).
      try { s.dragDropManager?.destroy(); s.dragDropManager = undefined; } catch (_) { /* ignore */ }
      // Tear down the ambient pedestrian layer (MS-0MUYGFW7T00579Z1).
      try { s.msPedestrians?.destroy?.(); } catch (_) { /* presentation-only */ }
      // Release the canvas-scoped native-menu suppression (MS-0MX5AGGUI0080HVB).
      try { s.contextMenuController?.destroy(); s.contextMenuController = undefined; } catch (_) { /* presentation-only */ }
      try {
        if (s.input && s.input.keyboard) {
          s.input.keyboard.off('keydown', endTurnKeyHandler);
          s.input.keyboard.off('keydown', escapeKeyHandler);
        } else if (typeof window !== 'undefined') {
          window.removeEventListener('keydown', endTurnKeyHandler as EventListener);
          window.removeEventListener('keydown', escapeKeyHandler as EventListener);
        }
      } catch (_) { /* ignore */ }
    });

    // Start first turn — suppress the day-banner at boot so it does not
    // fire while the tutorial offer or mode selector is waiting for a choice.
    // The deferred banner plays once the player confirms a mode (see
    // showNewGameSelector) and is suppressed for the tutorial path
    // (MS-0MV0319OC002H15F).
    s.deferredWeekBanner = true;
    s.startTurnPhase(false, true);
  
}

export function handleResize(lmCtx: MainStreetLifecycleManagerContext): void {

    const s = lmCtx.scene;
    s.layout = s.computeLayout();

    // Keep SVG texture cache aligned with display metrics (DPR/viewport).
    try {
      s.msSvgTextureManager?.syncDisplayMetrics?.();
    } catch {
      // ignore in constrained test environments
    }

    // Regenerate textures at new sizes on resize.
    s.prewarmVisibleCardTextures();
    // Re-clamp the ambient pedestrian layer into the new street band
    // (MS-0MUYGFW7T00579Z1). Presentation-only; failures are swallowed.
    try { s.msPedestrians?.resize?.(); } catch (_) { /* presentation-only */ }
    s.challengeContainer.setPosition(s.layout.challengeX, s.layout.challengeY);
    s.logContainer.setPosition(s.layout.logX, s.layout.logY);
    s.refreshAll();
  
}
