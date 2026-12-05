/**
 * Main Street: HUD Rendering
 *
 * Header, instructions, full/HUD refresh, challenge tracker, action buttons,
 * activity log, applicant panel, and upcoming-effect line.
 *
 * Import graph: depends only on `MainStreetRendererContext` (type).
 *
 * @module
 */

import { FONT_FAMILY, clearTransientHud, markHudTransient } from '@ui';
import { attachHudTooltipZone, mainStreetRenderCardSvg } from '@ui/Renderer/adapters/MainStreetAdapter';
import type { StaffCard } from '../MainStreetCards';
import { formatChallengeProgress } from '../MainStreetChallenges';
import { computeScore, findHumanSeatId } from '../MainStreetEngine';
import { buildCardTooltipInfo, weekLabel } from '../MainStreetFormatting';
import { hudLoanReadout } from '../MainStreetLoans';
import { getAffordableBusinessCards, getAffordableUpgradeCards, getEmptySlots } from '../MainStreetMarket';
import type { SpecializationSkill } from '../MainStreetStaffSkills';
import { STAFF_SKILL_CHIP_COLORS, getSkill, hasPeekCapableStaff } from '../MainStreetStaffSkills';
import type { PendingApplicant } from '../MainStreetState';
import { filterLogEntries, shouldShowLogFilterControls } from '../MainStreetLogFilter';
import { resolveLogSeatColour } from '../MainStreetStateLog';
import { BOX_STROKE, CHALLENGE_LINE_H, CHALLENGE_PAD, CHALLENGE_TITLE_H, HUD_BAR_HEIGHT_PX, LOG_COLORS, LOG_EMPTY_FILTER_MESSAGE, LOG_FILTER_ROW_H, LOG_FONT_SIZE, LOG_LINE_H, LOG_PAD, LOG_TITLE_H, PANEL_FILL, PANEL_FILL_ALPHA, PANEL_STROKE_ALPHA } from './MainStreetConstants';
import { refreshLogFilterRow } from './MainStreetRendererStreet';
import { HUD_ARIA_LABELS, buildActionTooltip, buildCivicLedgerTooltip, buildCoinsToRepTooltip, buildCoinsTooltip, buildHudScoreLine, buildRepToCoinsTooltip, buildReputationTooltip, buildScoreTooltip } from './MainStreetHudTooltips';
import {
  CIVIC_LEDGER_PAD,
  CIVIC_LEDGER_ROW_H,
  CIVIC_LEDGER_TITLE,
  CIVIC_LEDGER_TITLE_H,
  buildCivicLedgerRows,
  civicLedgerPanelRect,
  civicLedgerRowMeta,
  type CivicLedgerZone,
} from '../MainStreetCivicLedger';
import { isStorylineThreadLive, STORYLINE_STAGE_CRISIS, storylinePoolTitles } from '../MainStreetStorylineThreads';
import type { StorylineThread } from '../MainStreetStateTypes';
import { getEventTemplates } from '../MainStreetCards';
import type { MainStreetRendererContext } from './MainStreetRendererContext';
import { buildUpgradeOverlaySpec } from './UpgradeOverlaySpec';
import type { UpgradeOverlaySpec } from './UpgradeOverlaySpec';
import { createActionButton, createSceneTitle } from '@ui/Renderer';
import Phaser from 'phaser';
import { mainStreetAnchorPoint } from './MainStreetLayoutAdapter';
import { canHumanSeatAct } from './MainStreetTurnControllerCompetitive';
import { renderCompetitiveScoreboard } from './MainStreetRendererCompetitiveHud';
import { isPrimaryButton, isSecondaryButton, showCardContextMenuAt } from '../MainStreetContextMenu';

// Re-export for test imports
export { buildUpgradeOverlaySpec, type UpgradeOverlaySpec };


// markHudTransient and clearTransientHud are now imported from src/ui/Renderer

/**
 * Wrap a zero-argument button action so it only fires for a primary press.
 *
 * `createActionButton` invokes its callback with the Phaser pointer as the
 * first argument even though its declared type is `() => void`; reading it
 * through a rest parameter keeps the shared button API unchanged while making
 * right-click inert (MS-0MX5AGGUI0080HVB).
 */
function primaryButtonOnly(action: () => void): () => void {
  return (...args: unknown[]): void => {
    if (!isPrimaryButton(args[0] as Phaser.Input.Pointer | undefined)) return;
    action();
  };
}

export function createHeader(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;
    createSceneTitle(s, 'Main Street');
    createCardPacksButton(s);
  
}

/**
 * Create the always-visible **Card Packs** entry point (F9 /
 * CG-0MUZIS4KZ003R1HP) in the top-right header area beside the engine
 * Help/Settings buttons.
 *
 * Positioned entirely via SLL (the `cardPacksButton` zone anchor), so no pixel
 * coordinates are hard-coded. Opening it shows the reusable core
 * `CardPackListing` overlay. Skipped in replay mode (the overlay is UI-only).
 */
function createCardPacksButton(s: MainStreetRendererContext['scene']): void {
  if (s?.replayMode) return;
  try {
    const center = mainStreetAnchorPoint('cardPacksButton', 'center');
    const buttonW = 92;
    const buttonH = 30;
    const button = createActionButton(
      s,
      Math.round(center.x - buttonW / 2),
      Math.round(center.y - buttonH / 2),
      buttonW,
      'Card Packs',
      () => s.showCardPacks(),
      { height: buttonH, depth: 1102, fontSize: '12px' },
    );
    if (s.hudContainer) s.hudContainer.add(button);
  } catch {
    // Non-fatal: a missing HUD container must never block scene creation.
  }
}



export function refreshAll(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;
    // A board change invalidates any presented context menu (MS-0MX5AGGUI0080HVB).
    s.contextMenuController?.dismiss?.();
    renderer.refreshHud();
    renderer.refreshStreetGrid();
    renderer.refreshMarket();
    renderer.refreshIncidentQueue();
    renderer.refreshPlayerHand();
    renderer.refreshActionButtons();
    renderer.refreshChallengeTracker();
    renderer.refreshCivicLedger();
    renderer.refreshLog();
    renderer.refreshApplicant();
    s.updateSvgDebugOverlay();
  
}

export function refreshAllExceptStreet(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;
    // A board change invalidates any presented context menu (MS-0MX5AGGUI0080HVB).
    s.contextMenuController?.dismiss?.();
    renderer.refreshHud();
    renderer.refreshMarket();
    renderer.refreshIncidentQueue();
    renderer.refreshPlayerHand();
    renderer.refreshActionButtons();
    renderer.refreshChallengeTracker();
    renderer.refreshCivicLedger();
    renderer.refreshLog();
    s.updateSvgDebugOverlay();
  
}

/**
 * Render the two Community Favour buttons inside the widened HUD strip
 * (CG-0MUFAITED0088AGN).
 *
 * The buttons live in `hudContainer` (so they render above the strip), are
 * `markHudTransient`-tagged (so `clearTransientHud` removes them on refresh),
 * and carry i18n tooltips + aria labels. They render only in the market /
 * applicant phases — the exchange is only legal in `MarketPhase`.
 */
function renderFavourButtons(s: MainStreetRendererContext['scene']): void {
  if (s.uiPhase !== 'market' && s.uiPhase !== 'applicant') return;

  const {
    favourCoinsToRepX, favourRepToCoinsX, favourButtonW, favourButtonH, hudY,
  } = s.layout;
  const favourY = hudY - favourButtonH / 2;

  const favourGone = s.state.favourUsedThisTurn;
  const coinsToRepCost = s.state.config.favourCoinsToRepCost;
  const repToCoinsRepCost = s.state.config.favourRepToCoinsRepCost;
  const repToCoinsCoinGain = s.state.config.favourRepToCoinsCoinGain;
  const coinsToRepDisabled = favourGone || s.state.resourceBank.coins < coinsToRepCost;
  const repToCoinsDisabled = favourGone || s.state.resourceBank.reputation < repToCoinsRepCost;

  const coinsToRepBtn = markHudTransient(createActionButton(
    s, favourCoinsToRepX, favourY, favourButtonW,
    `${coinsToRepCost}c → 1r`,
    () => s.onCommunityFavourClick('coins-to-rep'),
    {
      height: favourButtonH,
      fillColor: coinsToRepDisabled ? 0x2a2a2a : 0x442244,
      fillAlpha: 0.8,
      strokeColor: coinsToRepDisabled ? 0x444444 : 0xaa44aa,
      textColor: coinsToRepDisabled ? '#666666' : '#ff88ff',
      fontSize: '13px',
      disabled: coinsToRepDisabled,
    },
  ));
  s.hudContainer.add(coinsToRepBtn);

  const repToCoinsBtn = markHudTransient(createActionButton(
    s, favourRepToCoinsX, favourY, favourButtonW,
    `${repToCoinsRepCost}r → ${repToCoinsCoinGain}c`,
    () => s.onCommunityFavourClick('rep-to-coins'),
    {
      height: favourButtonH,
      fillColor: repToCoinsDisabled ? 0x2a2a2a : 0x224422,
      fillAlpha: 0.8,
      strokeColor: repToCoinsDisabled ? 0x444444 : 0x44aa44,
      textColor: repToCoinsDisabled ? '#666666' : '#88ff88',
      fontSize: '13px',
      disabled: repToCoinsDisabled,
    },
  ));
  s.hudContainer.add(repToCoinsBtn);

  if (!s.replayMode) {
    // Attach hover tooltips to the already-interactive button backgrounds
    // (`list[0]` is the background rectangle created by createActionButton).
    // `tapToggle: false` keeps the button's click action independent of the
    // tooltip; `alreadyInteractive: true` preserves the existing hit area.
    attachHudTooltipZone(
      s,
      coinsToRepBtn.list[0] as Phaser.GameObjects.Rectangle,
      HUD_ARIA_LABELS.favourCoinsToRep,
      () => buildCoinsToRepTooltip(s.state),
      { tapToggle: false, alreadyInteractive: true },
    );
    attachHudTooltipZone(
      s,
      repToCoinsBtn.list[0] as Phaser.GameObjects.Rectangle,
      HUD_ARIA_LABELS.favourRepToCoins,
      () => buildRepToCoinsTooltip(s.state),
      { tapToggle: false, alreadyInteractive: true },
    );
  }
}

export function refreshHud(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;

    // Remove only elements tagged as transient HUD items so that persistent overlay
    // objects (helpPanel, settingsPanel, buttons) that also reside in hudContainer are
    // not destroyed on each refresh.  Using removeAll(true) would destroy those persistent
    // children, breaking their parentContainer reference and causing the SidebarOverlay test
    // (and the live game) to lose the panels after the first refresh.
    clearTransientHud(s.hudContainer);

    // Competitive seat flight anchors are part of the transient HUD contract
    // (MS-0MW083MAN004JSCH): clearing them here — before anything re-renders —
    // means a shrunk roster, a re-layout or a return to single-player can never
    // leave a flight pointing at geometry that is gone. The renderer below
    // republishes the full map for the current roster.
    s.hudSeatAnchors = null;

    const score = computeScore(s.state);
    // Deferred-mutation window (CG-0MTR72P14000VO6Q): while the end-of-turn
    // animations run (income collection and/or incident reveal), the HUD must
    // show the PRE-animation values captured at endTurn() start, not the post-
    // delta state — the numbers change only when the feedback lands. Falls
    // back to the current state outside the window (or when no pre-values
    // were captured, e.g. reduced-motion / replay paths).
    const deferredWindow = s.incomeCollectionActive === true || s.incidentRevealActive === true;
    const deferredCoins = deferredWindow && s.previousCoins !== null
      ? s.previousCoins
      : s.state.resourceBank.coins;
    const deferredReputation = deferredWindow && s.previousReputation !== null
      ? s.previousReputation
      : s.state.resourceBank.reputation;
    // Display-only running totals (MS-0MUYAESVU007X2U8): while the deferred
    // window is active AND the reconciliation is counting, render the running
    // totals instead of the static pre-animation value. They step with the
    // coin/pip flights and land exactly on the post-reconciliation value; when
    // not counting (reduced motion / replay / outside the window) this is the
    // unchanged `deferredCoins` / `deferredReputation` fallback.
    const coins = deferredWindow && typeof s.displayedCoins === 'number'
      ? s.displayedCoins
      : deferredCoins;
    const reputation = deferredWindow && typeof s.displayedReputation === 'number'
      ? s.displayedReputation
      : deferredReputation;
    const { hudLeft, hudRight, hudWidth, favourBandRight, hudY } = s.layout;

    // Background strip — market-aligned to `hudLeft`..`hudRight` (AC2,
    // CG-0MUFAISSZ002TE1B). `setOrigin(0, 0.5)` makes x the left edge, so the
    // strip spans exactly [hudLeft, hudLeft + hudWidth] with no half-width maths.
    // Opaque panel alpha (0.85) shared with the market box / hand panel / Activity
    // Log so the strip reads as a solid section (MS-0MVPWQIPZ002PHPD AC2).
    const strip = markHudTransient(
      s.add.rectangle(hudLeft, hudY, hudWidth, HUD_BAR_HEIGHT_PX, PANEL_FILL, PANEL_FILL_ALPHA),
    );
    strip.setOrigin(0, 0.5);
    strip.setStrokeStyle(1, BOX_STROKE, PANEL_STROKE_ALPHA);
    s.hudContainer.add(strip);

    // Coins - left-aligned at the strip's left edge
    // Integer economy — HUD shows whole numbers (CG-0MTIO1M15001E9Y6).
    const coinText = markHudTransient(s.add.text(hudLeft + 10, hudY, `Coins: ${Math.round(coins)}`, {
      fontSize: '16px', fontStyle: 'bold', color: '#ffcc44', fontFamily: FONT_FAMILY,
    }).setOrigin(0, 0.5));
    s.hudContainer.add(coinText);
    // Retain the live text object so the display-only reconciliation steps can
    // re-render it in place (MS-0MUYAESVU007X2U8).
    s.hudCoinText = coinText;

    // Live HUD number anchors (MS-0MUYT57J80021CWW): the centre of the
    // NUMERIC portion of each counter label (label origin + prefix width +
    // number-width/2), NOT the centre of the whole label. The reputation
    // label's width depends on its text, so the old whole-label centre
    // drifted from the number; the numeric centre is what a coin/pip flight
    // should visibly land on. Published here as the single source of truth
    // for every coin/reputation → HUD flight destination.
    s.hudCoinAnchor = hudNumberAnchor(coinText, 'Coins: ', String(Math.round(coins)), hudY);

    // Reputation — left-aligned right of the reserved Community Favour band so
    // the two never overlap once the buttons move into the strip
    // (CG-0MUFAITED0088AGN).
    const repText = markHudTransient(s.add.text(favourBandRight + 40, hudY, `Reputation: ${Math.round(reputation)}`, {
      fontSize: '16px', fontStyle: 'bold', color: '#88bbff', fontFamily: FONT_FAMILY,
    }).setOrigin(0, 0.5));
    s.hudContainer.add(repText);
    // Retain the live text object so the display-only reconciliation steps can
    // re-render it in place (MS-0MUYAESVU007X2U8).
    s.hudRepText = repText;
    // Centre of the reputation text — used for the +/- delta pop position.
    const repX = repText.x + repText.width / 2;

    // Live reputation number anchor (MS-0MUYT57J80021CWW) — the centre of
    // the numeric portion of the `Reputation: N` label, published alongside
    // the coin anchor above.
    s.hudRepAnchor = hudNumberAnchor(repText, 'Reputation: ', String(Math.round(reputation)), hudY);

    // Score - right-aligned at the strip's right edge (shows x / y where y is
    // the effective win threshold — the per-seat target in competitive play,
    // MS-0MUZK652V001L71C).
    const scoreText = markHudTransient(s.add.text(hudRight - 10, hudY, buildHudScoreLine(s.state, score), {
      fontSize: '16px', fontStyle: 'bold', color: '#ff8844', fontFamily: FONT_FAMILY,
    }).setOrigin(1, 0.5));
    s.hudContainer.add(scoreText);

    // Week/year label — small text under the Score at the strip's right edge (CG-0MTT0K9RX0004QTE).
    const weekText = markHudTransient(s.add.text(
      hudRight - 10,
      hudY + 18,
      weekLabel(s.state.week, s.state.year),
      {
        fontSize: '12px',
        fontStyle: 'italic',
        color: '#aaaacc',
        fontFamily: FONT_FAMILY,
      }
    ).setOrigin(1, 0));
    s.hudContainer.add(weekText);

    // Active-loan obligation (MS-0MVPWSCRD004A6Z4): the remaining turns and
    // per-turn repayment sit beside the coin/reputation readouts, right-aligned
    // immediately left of the Score label. Anchoring to the Score's rendered
    // left edge (rather than a fixed x) keeps the readout clear of that label
    // for every score width. The readout is hidden entirely when loans are
    // disabled or the seat holds no loan (`hudLoanReadout` returns null), so
    // loans-off runs are pixel-identical.
    const loanReadout = hudLoanReadout(s.state);
    if (loanReadout) {
      const loanText = markHudTransient(s.add.text(
        scoreText.x - scoreText.width - 16,
        hudY,
        loanReadout,
        {
          fontSize: '13px',
          fontStyle: 'bold',
          color: '#ff6699',
          fontFamily: FONT_FAMILY,
        },
      ).setOrigin(1, 0.5));
      loanText.setName('loan-hud-readout');
      s.hudContainer.add(loanText);
    }

    // Community Favour buttons — inside the widened strip, between Coins and
    // Reputation (CG-0MUFAITED0088AGN).
    renderFavourButtons(s);

    // NOTE: the actions-remaining counter is intentionally NOT rendered in the
    // HUD strip. It lives in the action cluster above the End Turn button
    // (CG-0MUFAITX70081W41) so the player sees the action budget next to the
    // control it gates. Its tooltip moves with it (see `refreshActionButtons`).

    // Competitive scoreboard (MS-0MUTU8J9T0034OT7): render every seat's own
    // wallet/score above the strip so the shared (bound-seat) readout is not
    // the only view. Single-player is unchanged.
    if ((s.state.players?.length ?? 0) > 1) {
      renderCompetitiveScoreboard(renderer);
    }

    // HUD tooltip zones (desktop: pointer hover, mobile: tap toggle)
    if (!s.replayMode) {
      attachHudTooltipZone(s, coinText, HUD_ARIA_LABELS.coins, () => buildCoinsTooltip(s.state));
      attachHudTooltipZone(s, repText, HUD_ARIA_LABELS.rep, () => buildReputationTooltip(s.state));
      attachHudTooltipZone(s, scoreText, HUD_ARIA_LABELS.score, () => buildScoreTooltip(s.state, s.campaign));
    }

    s.animateHudValueChanges({
      coins: deferredCoins,
      reputation: deferredReputation,
      coinX: s.hudCoinAnchor?.x ?? hudLeft + 70,
      repX: s.hudRepAnchor?.x ?? repX,
      hudY,
    });
  
}

/**
 * Re-render the on-screen HUD totals in place from the display-only running
 * totals (MS-0MUYAESVU007X2U8). Called by each reconciliation step/snap so the
 * text visibly counts without a full (transient-clearing) refresh. A no-op
 * outside the deferred window or when the counters are not counting.
 */
export function syncHudTotals(renderer: MainStreetRendererContext): void {
  const s = renderer.scene;
  try {
    const deferredWindow = s.incomeCollectionActive === true || s.incidentRevealActive === true;
    if (!deferredWindow) return;
    if (s.hudCoinText && typeof s.displayedCoins === 'number') {
      s.hudCoinText.setText(`Coins: ${Math.round(s.displayedCoins)}`);
    }
    if (s.hudRepText && typeof s.displayedReputation === 'number') {
      s.hudRepText.setText(`Reputation: ${Math.round(s.displayedReputation)}`);
    }
  } catch {
    // Presentation-only — a missing/destroyed text object must never break a flight.
  }
}

export function refreshChallengeTracker(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;
    s.challengeContainer.removeAll(true);

    const challenges = s.state.activeChallenges;
    if (challenges.length === 0) return;

    // Dynamic height based on number of challenges
    const panelH = CHALLENGE_TITLE_H + challenges.length * CHALLENGE_LINE_H + CHALLENGE_PAD * 2;
    const challengeW = s.layout.challengeW;

    // Panel background
    const bg = s.add.graphics();
    bg.fillStyle(0x1a1408, 0.85);
    bg.fillRoundedRect(0, 0, challengeW, panelH, 4);
    bg.lineStyle(1, BOX_STROKE, 0.5);
    bg.strokeRoundedRect(0, 0, challengeW, panelH, 4);
    s.challengeContainer.add(bg);

    // Title bar
    const titleBg = s.add.graphics();
    titleBg.fillStyle(0x332816, 0.9);
    titleBg.fillRoundedRect(0, 0, challengeW, CHALLENGE_TITLE_H, { tl: 4, tr: 4, bl: 0, br: 0 });
    s.challengeContainer.add(titleBg);

    const completedCount = challenges.filter((ac: any) => ac.completed).length;
    const titleText = s.add.text(
      challengeW / 2, CHALLENGE_TITLE_H / 2,
      `Challenges (${completedCount}/${challenges.length})`,
      { fontSize: '11px', fontStyle: 'bold', color: '#aa9977', fontFamily: FONT_FAMILY },
    ).setOrigin(0.5);
    s.challengeContainer.add(titleText);

    // Challenge list -- compact single-line rows: indicator + title + description
    let yOff = CHALLENGE_TITLE_H + CHALLENGE_PAD;
    for (const ac of challenges) {
      const isComplete = ac.completed;
      const indicator = isComplete ? '\u2713' : '\u2022';  // checkmark or bullet
      const color = isComplete ? '#44ff44' : '#ccbbaa';
      const nameColor = isComplete ? '#66aa66' : '#ddccbb';

      // Indicator
      const indicatorText = s.add.text(CHALLENGE_PAD, yOff, indicator, {
        fontSize: '13px', fontStyle: 'bold', color, fontFamily: FONT_FAMILY,
      }).setOrigin(0, 0);
      s.challengeContainer.add(indicatorText);

      // Challenge title
      const challengeText = s.add.text(
        CHALLENGE_PAD + 16, yOff,
        ac.challenge.title,
        {
          fontSize: '11px',
          fontStyle: isComplete ? 'italic' : 'normal',
          color: nameColor,
          fontFamily: FONT_FAMILY,
        },
      ).setOrigin(0, 0);
      s.challengeContainer.add(challengeText);

      // Live progress (MS-0MUI7ZJK8003HY9J): progress-capable challenges show
      // `<current>/<target>` right-aligned against the description column. It
      // is right-aligned at the description start (minus a small gutter) so it
      // never overlaps the description and changes nothing for the challenges
      // that carry no progress provider.
      const progressLabel = formatChallengeProgress(ac.challenge, s.state);
      if (progressLabel) {
        const progressText = s.add.text(
          challengeW * 0.42 - 6, yOff,
          progressLabel,
          {
            fontSize: '10px',
            fontStyle: 'bold',
            color,
            fontFamily: FONT_FAMILY,
          },
        ).setOrigin(1, 0);
        s.challengeContainer.add(progressText);
      }

      // Description (right portion of the row)
      const descText = s.add.text(
        challengeW * 0.42, yOff,
        ac.challenge.description,
        {
          fontSize: '10px',
          color: isComplete ? '#558855' : '#998877',
          fontFamily: FONT_FAMILY,
          wordWrap: { width: challengeW * 0.56 },
        },
      ).setOrigin(0, 0);
      s.challengeContainer.add(descText);

      yOff += CHALLENGE_LINE_H;
    }
  
}

/**
 * Civic Ledger panel (`MS-0MWZ7C5KG003EKSD`): one compact row per **live**
 * storyline thread showing the arc name, its stage (Warning / Crisis) and the
 * weeks left on its fuse.
 *
 * Placement — the panel is bottom-anchored to the incident-queue column
 * (`queueTop` .. `queueTop + eventsHeight`), in the free space below the
 * dynamic-height `Upcoming` panel and above the Staff Pile. The column is the
 * only contested-real-estate slot with room for a title plus three rows, and
 * bottom-anchoring means no row count can ever push the panel into the Staff
 * Pile / action row. Geometry lives in `MainStreetCivicLedger` (pure, unit
 * tested) and the `Upcoming` height comes from the same constants the queue
 * renderer uses, so the two panels cannot disagree.
 *
 * Hidden entirely when no thread is live — no empty panel, no idle chrome
 * (the earlier always-on storyline indicator was removed for exactly this
 * pressure, `MS-0MUYAF2AD0066XO9`).
 *
 * **Competitive decision (recorded):** the panel renders in single-player
 * only. In competitive play the right-hand column already carries the
 * per-seat scoreboard and every seat's wallet above the shared HUD strip, and
 * threads are shared run state — a seat-scoped ledger row would need a new
 * per-seat model the epic deliberately avoided. Competitive players still get
 * the stage/beat narration in the shared Activity Log.
 */
export function refreshCivicLedger(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;
    const container = s.civicLedgerContainer;
    if (!container) return;

    container.removeAll(true);

    // Single-player only (see the decision note above).
    const competitive = (s.state.players?.length ?? 0) > 1;
    const threads: readonly StorylineThread[] = competitive
      ? []
      : (s.state.storylineThreads ?? []);
    const liveThreads = threads.filter((thread) => isStorylineThreadLive(thread));
    if (liveThreads.length === 0) {
      container.setVisible(false);
      return;
    }

    // Arc titles come from content (the thread record stores ids only), with
    // the arc id as the fallback for a save whose content has since gone.
    const titles = storylinePoolTitles(
      getEventTemplates(),
      liveThreads.map((thread) => thread.id),
    );
    const titlesById: ReadonlyMap<string, string> = new Map(
      liveThreads.map(
        (thread, index) => [thread.id, titles[index] ?? thread.id] as const,
      ),
    );
    const rows = buildCivicLedgerRows(liveThreads, titlesById);
    if (rows.length === 0) {
      container.setVisible(false);
      return;
    }

    const zone: CivicLedgerZone = {
      queueTop: s.layout.queueTop,
      eventsHeight: s.layout.eventsHeight,
      logX: s.layout.logX,
      logW: s.layout.logW,
    };
    const rect = civicLedgerPanelRect(zone, rows.length);
    container.setPosition(rect.x, rect.y);
    container.setVisible(true);

    // Panel background — the shared opaque play-panel treatment.
    const bg = s.add.graphics();
    bg.fillStyle(PANEL_FILL, PANEL_FILL_ALPHA);
    bg.fillRoundedRect(0, 0, rect.w, rect.h, 4);
    bg.lineStyle(1, BOX_STROKE, PANEL_STROKE_ALPHA);
    bg.strokeRoundedRect(0, 0, rect.w, rect.h, 4);
    container.add(bg);

    // Title bar, mirroring the Activity Log / Challenges / Upcoming panels.
    const titleBg = s.add.graphics();
    titleBg.fillStyle(0x332816, 0.9);
    titleBg.fillRoundedRect(0, 0, rect.w, CIVIC_LEDGER_TITLE_H, { tl: 4, tr: 4, bl: 0, br: 0 });
    container.add(titleBg);

    const titleText = s.add.text(
      rect.w / 2, CIVIC_LEDGER_TITLE_H / 2,
      `${CIVIC_LEDGER_TITLE} (${rows.length})`,
      { fontSize: '9px', fontStyle: 'bold', color: '#aa9977', fontFamily: FONT_FAMILY },
    ).setOrigin(0.5);
    titleText.setName('civic-ledger-title');
    container.add(titleText);

    let yOff = CIVIC_LEDGER_TITLE_H + CIVIC_LEDGER_PAD;
    for (const row of rows) {
      const nameText = s.add.text(CIVIC_LEDGER_PAD + 2, yOff, row.arcTitle, {
        fontSize: '10px',
        color: row.stage === STORYLINE_STAGE_CRISIS ? '#ff8866' : '#ddccbb',
        fontFamily: FONT_FAMILY,
      }).setOrigin(0, 0);
      nameText.setName('civic-ledger-row');
      nameText.setData('arcId', row.arcId);
      nameText.setData('stage', row.stage);
      nameText.setData('weeksRemaining', row.weeksRemaining);
      container.add(nameText);

      // Stage + remaining weeks, right-aligned in the row.
      const metaText = s.add.text(rect.w - CIVIC_LEDGER_PAD - 2, yOff, civicLedgerRowMeta(row), {
        fontSize: '10px',
        fontStyle: 'bold',
        color: row.stage === STORYLINE_STAGE_CRISIS ? '#ff6644' : '#ccbbaa',
        fontFamily: FONT_FAMILY,
      }).setOrigin(1, 0);
      metaText.setName('civic-ledger-row-meta');
      metaText.setData('arcId', row.arcId);
      container.add(metaText);

      // Row tooltip: the stage and what the fuse expiring does. A transparent
      // hit area spans the row so the whole line is hoverable / tap-togglable.
      if (!s.replayMode) {
        const hit = s.add.rectangle(
          rect.w / 2, yOff + CIVIC_LEDGER_ROW_H / 2, rect.w - 4, CIVIC_LEDGER_ROW_H,
          0x000000, 0.001,
        );
        hit.setName('civic-ledger-row-hit');
        hit.setData('arcId', row.arcId);
        container.add(hit);
        attachHudTooltipZone(
          s,
          hit,
          HUD_ARIA_LABELS.civicLedgerRow,
          () => buildCivicLedgerTooltip(row),
        );
      }

      yOff += CIVIC_LEDGER_ROW_H;
    }
  
}

/**
 * Render the actions-remaining counter right-aligned above the action cluster's
 * button row, with the shared action tooltip attached (CG-0MUFAITX70081W41).
 *
 * The counter lives in `actionContainer` (never the HUD strip) so it sits next
 * to the End Turn / Cancel button it gates. `actionContainer.removeAll(true)`
 * on each refresh cleans it up — no transient tagging needed.
 */
function renderActionCounter(
  s: MainStreetRendererContext['scene'],
  rightX: number,
  by: number,
): Phaser.GameObjects.Text {
  const banked = s.state.bankedActions ?? 0;
  const actionLabel = `${s.state.actionsRemaining} action${s.state.actionsRemaining !== 1 ? 's' : ''} left`
    + (banked > 0 ? ` (${banked} banked)` : '');
  const actionText = s.add.text(rightX, by - 22, actionLabel, {
    fontSize: '14px', fontStyle: 'bold',
    color: s.state.actionsRemaining > 0 ? '#aaffaa' : '#ff6666',
    fontFamily: FONT_FAMILY,
  }).setOrigin(1, 1);
  s.actionContainer.add(actionText);
  if (!s.replayMode) {
    attachHudTooltipZone(s, actionText, HUD_ARIA_LABELS.action, () => buildActionTooltip(s.state));
  }
  return actionText;
}

export function refreshActionButtons(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;
    s.actionContainer.removeAll(true);

    // The applicant phase (CG-0MSTOATDU006UGAX) deliberately shares the
    // market action bar so End Turn stays reachable — ending the turn
    // auto-declines an unresolved applicant instead of stranding the player.
    // In competitive mode the market controls are hidden while an AI seat is
    // active (input is gated in the controller too; MS-0MUTU8J9T0034OT7).
    if ((s.uiPhase === 'market' || s.uiPhase === 'applicant') && canHumanSeatAct(s.state)) {
      const rightX = s.layout.gameW - 24;
      const by = s.layout.actionY;

      // Affordable summary
      const affordable = getAffordableBusinessCards(s.state);
      const upgradeable = getAffordableUpgradeCards(s.state);
      const emptySlots = getEmptySlots(s.state);

      const summaryParts: string[] = [];
      if (affordable.length > 0 && emptySlots.length > 0) {
        summaryParts.push(`${affordable.length} businesses`);
      }
      if (upgradeable.length > 0) {
        summaryParts.push(`${upgradeable.length} upgrades`);
      }
      const summaryStr = summaryParts.length > 0
        ? `Can buy: ${summaryParts.join(', ')}`
        : 'No affordable cards';

      const summary = s.add.text(rightX, by - 4, summaryStr, {
        fontSize: '12px', color: '#887766', fontFamily: FONT_FAMILY,
      }).setOrigin(1, 1);
      s.actionContainer.add(summary);

      // Actions-remaining counter — right-aligned, stacked above the summary
      // line and the End Turn button (CG-0MUFAITX70081W41).
      renderActionCounter(s, rightX, by);

      // End Turn button (right-aligned)
      const btnW = s.layout.actionButtonW;

      const endBtn = createActionButton(s, rightX - btnW, by + 4, btnW, 'End Turn', () => {
        s.endTurn();
      });
      s.actionContainer.add(endBtn);

      // Peek button (staff peek skill, CG-0MSXOW6GN008ZSMN) — immediately to
      // the left of End Turn. Only offered while a peek-capable staff member
      // is employed; disabled once the once-per-turn gate is spent, when no
      // daily actions remain, or when the incident deck is empty. The Hint
      // button slot (MS-0MVPWQLIH008R5M3) is gone, so the row no longer
      // reserves 104px between End Turn and Peek.
      const hasPeekStaff = hasPeekCapableStaff(s.state);
      if (hasPeekStaff) {
        const peekDisabled = s.state.peekUsedThisTurn || s.state.actionsRemaining <= 0 || s.state.incidentDeck.length === 0;
        const peekBtn = createActionButton(
          s, rightX - btnW - 12 - btnW, by + 4, btnW,
          peekDisabled ? 'Peek \u2713' : 'Peek',
          () => s.onPeekClick(),
          {
            height: s.layout.actionButtonH,
            fillColor: peekDisabled ? 0x2a2a2a : 0x224422,
            fillAlpha: 0.8,
            strokeColor: peekDisabled ? 0x444444 : 0x44aa44,
            textColor: peekDisabled ? '#666666' : '#88ff88',
            fontSize: '14px',
            disabled: peekDisabled,
          },
        );
        s.actionContainer.add(peekBtn);
      }

      // Storyline Journal button (MS-0MUMP97LQ006PP1D) — left of the
      // End Turn/Peek cluster. Opens the journal overlay listing past
      // storyline choices and outcomes. Always available (it shows an empty
      // state before any choice).
      let leftmostX = rightX - btnW;
      if (hasPeekStaff) leftmostX -= 12 + btnW;
      const journalBtn = createActionButton(
        s, leftmostX - 12 - btnW, by + 4, btnW, 'Journal',
        () => s.showStorylineJournal(),
        {
          height: s.layout.actionButtonH,
          fillColor: 0x2a2233,
          fillAlpha: 0.8,
          strokeColor: 0x8855aa,
          textColor: '#cc99ff',
          fontSize: '14px',
        },
      );
      s.actionContainer.add(journalBtn);

    } else if (s.uiPhase === 'placing-from-hand') {
      const rightX = s.layout.gameW - 24;
      const by = s.layout.actionY;

      const hand = s.state.hand ?? [];
      const selected = s.pendingHandIndex !== null ? hand[s.pendingHandIndex] : undefined;

      // Keep the action budget visible while placing from hand.
      renderActionCounter(s, rightX, by);

      const btnW = s.layout.actionButtonW;

      // Discard button — occupies the End Turn slot (rightmost action-bar
      // position), the same slot Cancel used to take alone. Discards the
      // selected hand card for reputation equal to its coin cost
      // (CG-0MTQ7KUVF009ELQK); no confirmation dialog.
      const repCost = selected?.cost ?? 0;
      const discardBtn = createActionButton(
        s, rightX - btnW, by + 4, btnW,
        repCost > 0 ? `Discard (-${repCost} rep)` : 'Discard',
        () => s.onDiscardHandCard(s.pendingHandIndex),
        {
          height: s.layout.actionButtonH,
          fillColor: 0x442222,
          fillAlpha: 0.8,
          strokeColor: 0xaa4444,
          textColor: '#ff8888',
          fontSize: '13px',
        },
      );
      s.actionContainer.add(discardBtn);

      // Cancel button (shifted left of Discard) — returns to market, card stays in hand
      const cancelBtn = createActionButton(s, rightX - 2 * btnW - 12, by + 4, btnW, 'Cancel', () => {
        s.pendingHandIndex = null;
        s.pendingHandJustMoved = false;
        s.justMovedHandCardId = null;
        s.clearMarketSelection();
        s.uiPhase = 'market';
        renderer.refreshAll();
      });
      s.actionContainer.add(cancelBtn);

    } else if (s.uiPhase === 'event-selected') {
      // Select-then-act for held event cards (CG-0MUEQ1BF000770B3): the
      // action bar offers [Play] (preserving the one-click play-event
      // behaviour) and [Discard] (in the End Turn slot, CG-0MTQ7KUVF009ELQK).
      const rightX = s.layout.gameW - 24;
      const by = s.layout.actionY;
      const btnW = s.layout.actionButtonW;

      const hand = s.state.hand ?? [];
      const selected = s.pendingHandIndex !== null ? hand[s.pendingHandIndex] : undefined;

      // Discard (rightmost — the End Turn slot).
      const repCost = selected?.cost ?? 0;
      const discardBtn = createActionButton(
        s, rightX - btnW, by + 4, btnW,
        repCost > 0 ? `Discard (-${repCost} rep)` : 'Discard',
        () => s.onDiscardHandCard(s.pendingHandIndex),
        {
          height: s.layout.actionButtonH,
          fillColor: 0x442222,
          fillAlpha: 0.8,
          strokeColor: 0xaa4444,
          textColor: '#ff8888',
          fontSize: '13px',
        },
      );
      s.actionContainer.add(discardBtn);

      // Play (left of Discard) — the existing one-click play-event path.
      const playBtn = createActionButton(
        s, rightX - 2 * btnW - 12, by + 4, btnW, 'Play',
        () => s.onPlayHeldEvent(s.pendingHandIndex ?? undefined),
        {
          height: s.layout.actionButtonH,
          fillColor: 0x224422,
          fillAlpha: 0.8,
          strokeColor: 0x44aa44,
          textColor: '#88ff88',
          fontSize: '13px',
        },
      );
      s.actionContainer.add(playBtn);

      // Cancel (left of Play) — clears the selection and returns to market.
      const cancelBtn = createActionButton(s, rightX - 3 * btnW - 24, by + 4, btnW, 'Cancel', () => {
        s.pendingHandIndex = null;
        s.clearMarketSelection();
        s.uiPhase = 'market';
        renderer.refreshAll();
      });
      s.actionContainer.add(cancelBtn);

    } else if (s.uiPhase === 'placing-business') {
      const rightX = s.layout.gameW - 24;
      const by = s.layout.actionY;

      // Keep the action budget visible while placing a business.
      renderActionCounter(s, rightX, by);

      // Cancel button (right-aligned)
      const btnW = s.layout.actionButtonW;
      const cancelBtn = createActionButton(s, rightX - btnW, by + 4, btnW, 'Cancel', () => {
        s.pendingBusinessCard = null;
        s.pendingBusinessSourceIndex = null;
        s.clearMarketSelection();
        s.uiPhase = 'market';
        renderer.refreshAll();
      });
      s.actionContainer.add(cancelBtn);
    }

    // Staff applicant phase (CG-0MSTOATDU006UGAX): the applicant overlay
    // presents Hire/Decline itself; the former persistent applicant guidance
    // line is dropped (see the producer list on MS-0MVPWQK3U003DIR6).
  
}

export function refreshLog(renderer: MainStreetRendererContext): void {

    const s = renderer.scene;
    const entries = s.state.activityLog;
    const newCount = entries.length;

    // ── Filter-controls row sync (MS-0MW3PFSMB002EIY6) ────────────
    // Repaint the All / You / AI row for the current mode and selection on
    // every log refresh, so mode changes that flow through `refreshAll` (new
    // game selection, tutorial start, turn end) keep the row visible/active
    // treatment correct. Runs before the deferral gate so a filter click
    // during the end-of-turn window highlights the clicked control
    // immediately while the log content itself stays deferred.
    refreshLogFilterRow(renderer);

    // ── Filter projection (MS-0MW3PFRV6003LJLD) ──────────────────
    // Presentation-only: derive the visible subset BEFORE the render loop and
    // use it for content height, scroll bounds, the empty-state line and the
    // per-entry visibility pass, so a filtered log never accounts for hidden
    // entries. The pure predicate (`filterLogEntries`) never mutates
    // `state.activityLog`, preserves entry order and keeps shared/turn-level
    // entries visible under every filter (Q2 = A). The human seat resolves
    // exactly as the engine derives it (`findHumanSeatId`), `-1` without a
    // human seat so You/AI buckets stay empty there. The unfiltered
    // `state.activityLog` stays the source of truth for the preserved
    // contracts — the deferral gate (MS-0MURBOD2E009SOM2), the scene-restart
    // reset (MS-0MV14JDUG000E1V6) and the re-render trigger
    // (MS-0MV1BMMO900824N9).
    const humanSeatId = (s.state.players?.length ?? 0) > 1 ? findHumanSeatId(s.state) : -1;
    const visibleEntries = filterLogEntries(entries, s.logFilter, humanSeatId);

    // Visible area inside the panel (below title bar, above bottom edge). In
    // competitive play the filter-controls row reserves `LOG_FILTER_ROW_H`
    // beneath the title bar, so it is subtracted here to keep scroll bounds
    // correct; single-player / tutorial hide the controls
    // (`shouldShowLogFilterControls`) and consume no vertical space.
    const filterRowH = shouldShowLogFilterControls(s.state) ? LOG_FILTER_ROW_H : 0;
    const visibleH = Math.max(1, s.layout.logH - LOG_TITLE_H - filterRowH - 4);

    // ── Deferral gate (MS-0MURBOD2E009SOM2) ─────────────────────
    // When logDeferredUntilPhaseComplete is true, suppress all rendering
    // so log entries added during end-of-turn closing only appear AFTER
    // the upcoming/phase UI updates have been displayed to the player.
    // Do NOT update logPrevEntryCount (or logPrevFilter) while deferred — the
    // next render after deferral is cleared must see the count/filter change
    // and re-render; a filter change made while deferred therefore applies on
    // the next render instead of forcing one out of order.
    //
    // Reset contract (MS-0MV14JDUG000E1V6): the flag is scene-instance
    // state, so `createScene()` resets it on every scene creation. Without
    // that reset a flag left set across a `scene.restart()` kept this branch
    // early-returning and the Activity Log stayed blank for the rest of the
    // session (regression introduced by 7441311 / MS-0MURBOD2E009SOM2).
    if (s.logDeferredUntilPhaseComplete) {
      // Compute scroll bounds from existing content only (no re-render).
      if (s.logTotalContentH <= visibleH) {
        s.logMaxScroll = 0;
        s.logScrollOffset = 0;
      } else {
        s.logMaxScroll = s.logTotalContentH - visibleH;
        if (s.logAutoScroll) {
          s.logScrollOffset = s.logMaxScroll;
        } else {
          s.logScrollOffset = Phaser.Math.Clamp(s.logScrollOffset, 0, s.logMaxScroll);
        }
      }
      s.logContentContainer.setY(LOG_TITLE_H + 2 - s.logScrollOffset);
      return;
    }

    // ── Re-render when the entry count changed OR the filter changed ──
    // A filter change is a re-render trigger even when the entry count is
    // unchanged, tracked alongside `logPrevEntryCount` (MS-0MV1BMMO900824N9
    // extended for the filter rule): selecting a filter re-renders a
    // same-length log through the pure predicate.
    if (newCount !== s.logPrevEntryCount || s.logFilter !== s.logPrevFilter) {
      s.logPrevEntryCount = newCount;
      s.logPrevFilter = s.logFilter;

      // Render the filter-visible entries to compute the true total content
      // height. Per-entry visibility (applied below) hides off-screen entries.
      s.logContentContainer.removeAll(true);

      const contentW = s.layout.logW - LOG_PAD * 2;
      let yOff = 0;

      if (visibleEntries.length === 0) {
        // Empty state (MS-0MW3PFRV6003LJLD): a filter with no matching
        // entries — even shared/turn-level ones — renders a clear, non-blank
        // single line instead of an empty panel.
        const emptyTxt = s.add.text(LOG_PAD, 0, LOG_EMPTY_FILTER_MESSAGE, {
          fontSize: `${LOG_FONT_SIZE}px`,
          fontStyle: 'italic',
          color: LOG_COLORS.neutral,
          fontFamily: FONT_FAMILY,
          wordWrap: { width: contentW },
        });
        s.logContentContainer.add(emptyTxt);
        yOff += Math.max(LOG_LINE_H, emptyTxt.height + 2);
      }

      for (let i = 0; i < visibleEntries.length; i++) {
        const entry = visibleEntries[i];
        if (!entry) continue;

        const color = LOG_COLORS[entry.type] ?? LOG_COLORS.neutral;
        const isTurnHeader = entry.type === 'turn-header';

        if (isTurnHeader) {
          // Subtle background bar for turn headers.
          // Use setPosition(0, yOff) so that barBg.y correctly reflects
          // the entry position, enabling per-entry visibility checks.
          const barBg = s.add.graphics();
          barBg.fillStyle(0x443311, 0.5);
          barBg.fillRect(0, 0, s.layout.logW, LOG_LINE_H);
          barBg.setPosition(0, yOff);
          s.logContentContainer.add(barBg);
        }

        // Seat-attributable entries (competitive mode) carry a coloured label
        // prefix (F3 of MS-0MUWNTN8W006C7EF): the label is drawn in a legible
        // variant of the seat's colour, the body in the line-type colour.
        let bodyX = LOG_PAD;
        let bodyWrapW = contentW;
        if (entry.seatLabel && entry.seatColour) {
          const prefix = s.add.text(LOG_PAD, yOff, `${entry.seatLabel} `, {
            fontSize: `${LOG_FONT_SIZE}px`,
            fontStyle: 'bold',
            color: resolveLogSeatColour(entry.seatColour, color),
            fontFamily: FONT_FAMILY,
          });
          s.logContentContainer.add(prefix);
          bodyX = LOG_PAD + Math.ceil(prefix.width);
          bodyWrapW = Math.max(20, contentW - Math.ceil(prefix.width));
        }

        const txt = s.add.text(bodyX, yOff, entry.text, {
          fontSize: `${LOG_FONT_SIZE}px`,
          fontStyle: isTurnHeader ? 'bold' : 'normal',
          color,
          fontFamily: FONT_FAMILY,
          wordWrap: { width: bodyWrapW },
        });
        s.logContentContainer.add(txt);

        // Use actual rendered height to handle word-wrapped lines
        yOff += Math.max(LOG_LINE_H, txt.height + 2);
      }

      s.logTotalContentH = yOff;
    }

    // ── Compute scroll bounds using actual total content height ──
    if (s.logTotalContentH <= visibleH) {
      s.logMaxScroll = 0;
      s.logScrollOffset = 0;
    } else {
      s.logMaxScroll = s.logTotalContentH - visibleH;

      if (s.logAutoScroll) {
        s.logScrollOffset = s.logMaxScroll;
      } else {
        s.logScrollOffset = Phaser.Math.Clamp(s.logScrollOffset, 0, s.logMaxScroll);
      }

      const atBottom = s.logScrollOffset >= s.logMaxScroll - 4;
      s.logAutoScroll = atBottom;
    }

    // Apply scroll by shifting the content container upward.
    s.logContentContainer.setY(LOG_TITLE_H + 2 - s.logScrollOffset);

    // ── Per-entry visibility safety net ────────────────
    // Explicitly hide any child whose local Y falls outside the visible
    // window [scrollOffset, scrollOffset + visibleH).
    //
    // The clip itself is renderer-aware (`ContainerClip`): a GeometryMask on
    // Canvas, a Mask filter on WebGL (Phaser 4 made `setMask` a no-op under
    // WebGL, so relying on the mask alone used to leak content in WebGL
    // boots). This visibility pass still earns its keep on both renderers:
    // it keeps off-window entries out of the display list's render work and
    // bounds the damage if a clip is ever unavailable (e.g. no WebGL
    // context). It cannot clip a *partially* visible entry, which is why the
    // renderer-aware clip above remains the primary mechanism.
    const visibleStart = s.logScrollOffset;
    const visibleEnd = s.logScrollOffset + visibleH;
    for (const child of s.logContentContainer.list) {
      const localY = (child as any).y;
      if (localY >= visibleStart && localY < visibleEnd) {
        child.setVisible(true);
      } else {
        child.setVisible(false);
      }
    }

    s.updateLogMask();
  
}

export function refreshApplicant(renderer: MainStreetRendererContext): boolean {

    const s = renderer.scene as any;
    const pending = s.pendingApplicant as PendingApplicant | null;
    const isApplicantPhase = s.uiPhase === 'applicant';

    // ── Not presenting: tear down any stale overlay ──
    // Skip the teardown while an exit tween is mid-flight, otherwise the
    // tween would be animating a destroyed container.
    if (!isApplicantPhase || !pending) {
      if (!s.applicantAnimating) {
        (s as { clearApplicantOverlay?: () => void }).clearApplicantOverlay?.();
      }
      return false;
    }

    const card = pending.card as StaffCard;

    // ── Already rendered this applicant → leave it alone (no re-animate) ──
    if (s.applicantOverlayContainer && s.applicantRenderedId === card.id) {
      return true;
    }

    // New/changed applicant: rebuild from scratch.
    (s as { clearApplicantOverlay?: () => void }).clearApplicantOverlay?.();

    const container: Phaser.GameObjects.Container = s.add.container(0, 0);
    container.setName('applicantOverlay');
    // Above the action bar (depth 100 within hudContainer) but
    // below modal overlays (199-201), so the applicant reads as a prominent
    // in-play decision without covering dialogs.
    container.setDepth(120);
    if (s.hudContainer) s.hudContainer.add(container);
    s.applicantOverlayContainer = container;
    s.applicantRenderedId = card.id;

    const cardW = s.layout.handCardW ?? 120;
    const cardH = s.layout.handCardH ?? 170;

    // ── Card face (local origin 0,0 = card centre) ──
    const cardImg = mainStreetRenderCardSvg(s, container, card.id, cardW, cardH);
    cardImg.setOrigin(0.5, 0.5).setDepth(10);

    // ── Skill-chip badges (same pattern as market-rendered staff cards) ──
    const skillIds = Array.isArray(card.specializationSkillIds)
      ? card.specializationSkillIds
      : [];
    const skills: SpecializationSkill[] = [];
    for (const id of skillIds) {
      try { skills.push(getSkill(id)); } catch { /* forward-compat */ }
    }
    let chipY = Math.round(cardH / 2 - 8);
    for (const skill of skills) {
      const chipBg = STAFF_SKILL_CHIP_COLORS[skill.category] ?? '#444455';
      const chip = s.add.text(0, chipY, skill.name, {
        fontSize: '8px',
        fontStyle: 'bold',
        color: '#ffffff',
        fontFamily: FONT_FAMILY,
        align: 'center',
        backgroundColor: chipBg,
        padding: { x: 3, y: 1 },
      });
      chip.setOrigin(0.5, 1);
      chip.setName(`applicantSkillBadge-${skill.id}`);
      chip.setDepth(11);
      container.add(chip);
      chipY -= 12;
    }

    // ── Business-type hint (CG-0MU3BTRGY0086CM9): the walk-on gate only
    // offers staff whose allowedBusinessTypes match a deployed business.
    // Surface the served types so the player sees why this applicant arrived.
    const types = Array.isArray(card.allowedBusinessTypes) && card.allowedBusinessTypes.length > 0
      ? card.allowedBusinessTypes.join('/')
      : 'Generalist';
    const typeHint = s.add.text(0, chipY, `Works: ${types}`, {
      fontSize: '8px',
      fontStyle: 'bold',
      color: '#ddeeff',
      fontFamily: FONT_FAMILY,
      align: 'center',
      backgroundColor: '#1a2f55',
      padding: { x: 3, y: 1 },
    });
    typeHint.setOrigin(0.5, 1);
    typeHint.setDepth(11);
    container.add(typeHint);

    // ── Interactive hover overlay (tooltip + pointer feedback) ──
    if (!s.replayMode) {
      const hover = s.add.rectangle(0, 0, cardW, cardH, 0x000000, 0.001);
      hover.setInteractive({ useHandCursor: true, cursor: 'pointer' });
      hover.on('pointerover', () => {
        const info = buildCardTooltipInfo(card, s.state.config, {}, { state: s.state });
        s.tooltipManager?.show(info, container.x, container.y);
      });
      hover.on('pointerout', () => s.tooltipManager?.hide());
      // Right-click opens the context menu for the applicant card: details
      // plus Hire / Decline (MS-0MX5AGHG7002E19K + MS-0MX5AGJYC008UZ3B).
      // No new hit area — this hover rectangle is already the tooltip target.
      hover.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
        if (!isSecondaryButton(pointer)) return;
        showCardContextMenuAt(s, pointer, { surface: 'applicant' });
      });
      hover.setDepth(12);
      container.add(hover);
    }

    // ── Hire / Decline buttons, below the card (container-local coords) ──
    const btnW = Math.round(cardW * 0.62);
    const btnH = 30;
    const btnY = cardH / 2 + 12;
    const hireBtn = createActionButton(
      s, -cardW / 2, btnY, btnW, 'Hire',
      primaryButtonOnly(() => { s.onHireApplicant(); }),
      {
        height: btnH,
        fillColor: 0x224422,
        fillAlpha: 0.9,
        strokeColor: 0x44aa44,
        textColor: '#88ff88',
        fontSize: '13px',
      },
    );
    hireBtn.setDepth(15);
    container.add(hireBtn);

    const declineBtn = createActionButton(
      s, 0, btnY, btnW, 'Decline',
      primaryButtonOnly(() => { s.onDeclineApplicant(); }),
      {
        height: btnH,
        fillColor: 0x442222,
        fillAlpha: 0.9,
        strokeColor: 0xaa4444,
        textColor: '#ff8888',
        fontSize: '13px',
      },
    );
    declineBtn.setDepth(15);
    container.add(declineBtn);

    // ── Title + salary, above the card (container-local coords) ──
    const hint = s.add.text(0, -cardH / 2 - 30, `Staff Applicant: ${card.name || 'Unknown'}`, {
      fontSize: '14px',
      fontStyle: 'bold',
      color: '#ffdd88',
      fontFamily: FONT_FAMILY,
    }).setOrigin(0.5, 0.5).setDepth(13);
    container.add(hint);

    const salaryText = s.add.text(0, -cardH / 2 - 12, `Salary: ${card.ongoingCost ?? 0}/turn`, {
      fontSize: '11px',
      color: '#ccaa66',
      fontFamily: FONT_FAMILY,
    }).setOrigin(0.5, 0.5).setDepth(14);
    container.add(salaryText);

    // ── Position from the SLL applicantOverlay zone, then walk on ──
    // The container position must be set before the walk-on tween: the
    // animator reads `container.x` as the destination.
    const centerX = s.layout.applicantCenterX ?? Math.round(s.layout.gameW / 2);
    const centerY = s.layout.applicantCenterY ?? Math.round(s.layout.gameH * 0.4);
    container.setPosition(centerX, centerY);

    if (s.msAnimator && !s.replayMode) {
      s.msAnimator.animateApplicantWalkOn(container, cardW, cardH, s.settingsPanel?.reducedMotion);
    }

    return true;
  
}

export function animateUpcomingEffectLine(renderer: MainStreetRendererContext,
    effect: { sourceEventId: string; description: string },
    rowIndex: number,
  ): Phaser.GameObjects.Text[] {

    const s = renderer.scene;
    // Mirror drawUpcomingPanel's layout math so the animated line lands in
    // the same row the static effect lines use.
    const { logX, queueTop } = s.layout;
    const panelX = logX;
    const pad = 8;
    const titleH = 22;
    const contentX = panelX + pad;
    const rowStartY = queueTop + titleH + pad + s.layout.queueCardH + 6 + 18;
    const lineY = rowStartY + 16 * rowIndex;

    const warnIcon = String.fromCodePoint(0x26A0);
    const dash = String.fromCodePoint(0x2014);
    const text = warnIcon + ' ' + effect.description + ' ' + dash + ' New';

    const chars: Phaser.GameObjects.Text[] = [];
    for (let i = 0; i < text.length; i++) {
      const char = s.add.text(contentX + i * 7, lineY, text[i], {
        fontSize: '10px',
        color: '#ff6644',
        fontFamily: FONT_FAMILY,
      }).setOrigin(0, 0).setScale(0);
      s.incidentQueueContainer.add(char);
      chars.push(char);

      // Grow in (one-letter reveal): scale 0 → 1 with a Back overshoot.
      s.time.delayedCall(i * 40, () => {
        try {
          s.tweens.add({
            targets: char,
            scaleX: 1,
            scaleY: 1,
            duration: 180,
            ease: 'Back.easeOut',
          });
        } catch { /* ignore */ }
      });

      // Shrink settle for new effects: a quick scale pulse after the grow.
      s.time.delayedCall(i * 40 + 260, () => {
        try {
          s.tweens.add({
            targets: char,
            scaleX: 0.92,
            scaleY: 0.92,
            duration: 120,
            yoyo: true,
          });
        } catch { /* ignore */ }
      });
    }
    return chars;
  
}

/**
 * Measure the rendered width of a substring (`value`) in the same font as
 * the given Phaser Text object (MS-0MUYT57J80021CWW). Phaser syncs the
 * canvas `font` to the label's style when it paints, so measuring on the
 * Text's own `context` returns the exact same metrics the label uses.
 * Defensive: a failure (e.g. mock/stub objects in tests) yields 0.
 */
function measureTextWidth(text: Phaser.GameObjects.Text, value: string): number {
  try {
    const style = (text as unknown as {
      style?: { syncFont?: (canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D) => void };
    }).style;
    const canvas = (text as unknown as { canvas?: HTMLCanvasElement }).canvas;
    const context = (text as unknown as { context?: CanvasRenderingContext2D }).context;
    if (style?.syncFont && canvas && context) style.syncFont(canvas, context);
    if (context && typeof context.measureText === 'function') {
      const measured = context.measureText(value).width;
      return Number.isFinite(measured) ? measured : 0;
    }
  } catch {
    // Presentation-only — never break the HUD render.
  }
  return 0;
}

/**
 * Compute the live HUD number anchor from its rendered label text
 * (MS-0MUYT57J80021CWW): the centre of the numeric portion — label origin +
 * prefix width + number-width/2 — at the strip baseline `hudY`. Returns
 * `null` only when measurement failed (callers then fall back to the legacy
 * approximate coordinate, e.g. the very first render).
 */
function hudNumberAnchor(
  text: Phaser.GameObjects.Text,
  prefix: string,
  numberText: string,
  hudY: number,
): { x: number; y: number } | null {
  try {
    const prefixWidth = measureTextWidth(text, prefix);
    const numberWidth = measureTextWidth(text, numberText);
    if (prefixWidth <= 0 && numberWidth <= 0) return null;
    return { x: text.x + prefixWidth + numberWidth / 2, y: hudY };
  } catch {
    return null;
  }
}
