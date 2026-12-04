/**
 * Browser-test game teardown that stops the loop synchronously *without*
 * draining the global canvas pool (MS-0MX4QYMOS0010CNL).
 *
 * ## Why this exists
 *
 * `game.destroy(true, false)` only *schedules* teardown: the real teardown runs
 * on the game loop's next frame. Under CPU contention that frame can be delayed
 * for seconds, so the previous test's game — renderer, tweens, input and loop —
 * lingers in the shared browser context and competes with the next file for
 * animation frames. That starvation is what stops Phaser's
 * `InputPlugin.preUpdate` from processing synthetic pointer events, so a drag
 * gesture or click never reaches its handler (CG-0MUE2U21C0007BKL).
 *
 * Running the deferred teardown now (mirroring `runDestroy`) closes that
 * window, so the loop is gone before the next test boots.
 *
 * ## Why it does not drain the canvas pool
 *
 * `@core-tests/helpers/phaserCanvasPool.destroyPhaserGame` additionally calls
 * `drainPhaserCanvasPool()`, which sets **every** canvas — including a live
 * Phaser `Text` object's own render canvas — to 0×0 and detaches it. If a queued
 * render frame from an unfinished tween/delayed-call then runs, Phaser's
 * `TextCanvasRenderer` calls `drawImage` on that 0×0 canvas and throws
 * `InvalidStateError: … width or height of 0` (observed reproducibly on
 * `MainStreetAutoAdvanceTurn`, MS-0MX4QYMOS0010CNL). A browser test file boots
 * only a handful of games, well inside the per-origin canvas budget, so the
 * drain is not needed here.
 *
 * @module tests/main-street/helpers/teardown
 */

import Phaser from 'phaser';

/**
 * Deterministically tear down a Phaser game: stop its loop now (so it cannot
 * starve the next test) and remove the parent container, but leave the global
 * canvas pool untouched.
 *
 * @param game - The game to tear down (may be `null`).
 * @param containerId - DOM id of the game's parent container (default
 *   `game-container`).
 */
export function destroyGameNow(
  game: Phaser.Game | null,
  containerId = 'game-container',
): void {
  if (game) {
    try {
      game.destroy(true, false);
    } catch {
      /* already torn down */
    }
    // Run the deferred teardown now if the loop has not already done so.
    if ((game as unknown as { pendingDestroy?: boolean }).pendingDestroy) {
      try {
        (game as unknown as { runDestroy: () => void }).runDestroy();
      } catch {
        /* already torn down */
      }
    }
  }

  const container = document.getElementById(containerId);
  if (container) container.remove();
}
