import { describe, expect, it } from "vitest";
import { makeRng } from "../src/engine/rng.ts";
import type { TableConfig } from "../src/game/config.ts";
import { GameController } from "../src/game/controller.ts";
import { humanOptions, humanPlayer, isHumansTurn } from "../src/game/selectors.ts";

const config: TableConfig = {
  tableSize: 6,
  opponents: ["rock", "calling-station", "maniac", "shark", "sir-bluffington"],
  startingStack: 200,
  smallBlind: 1,
  bigBlind: 2,
  escalateEvery: 0,
  deckStyle: "four-color",
  playerName: "Tester",
};

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Drive a session to a given number of completed hands, auto-checking/calling for the human. */
async function playHands(
  controller: GameController,
  hands: number,
  cfg: TableConfig = config,
): Promise<void> {
  controller.startSession(cfg);
  let completed = 0;
  let guard = 0;
  while (completed < hands) {
    if (++guard > 5000) throw new Error("session did not progress");
    await tick();
    const snap = controller.getSnapshot();
    if (snap.phase === "showdown") {
      completed += 1;
      if (completed >= hands) break; // leave the controller in showdown
      controller.nextHand();
      continue;
    }
    if (snap.state && isHumansTurn(snap.state)) {
      // Trivial human: check when free, otherwise call. Use humanPlayer, not players[0]
      // (players is button-ordered, so seat 0 is not always the hero).
      const hero = humanPlayer(snap.state)!;
      const canCheck = snap.state.currentBet === hero.committedThisRound;
      controller.humanAction({ type: canCheck ? "check" : "call", playerId: "hero" });
    }
  }
}

describe("GameController full-session runtime", () => {
  it("plays multiple hands end-to-end with correct chip conservation", async () => {
    const controller = new GameController(config, { rng: makeRng(12345), botDelayMs: 0 });
    const totalsByHand = new Map<number, Set<number>>();
    controller.subscribe(() => {
      const { state } = controller.getSnapshot();
      if (!state) return;
      const totals = totalsByHand.get(state.handNumber) ?? new Set();
      totals.add(state.players.reduce((sum, p) => sum + p.stack + p.committedTotal, 0));
      totalsByHand.set(state.handNumber, totals);
    });
    await playHands(controller, 8);

    const snap = controller.getSnapshot();
    expect(snap.stats.handsPlayed).toBe(8);
    expect(snap.phase).toBe("showdown");
    expect(snap.showdown).not.toBeNull();
    // Rebuys add chips between hands, but never during one.
    expect(totalsByHand.size).toBe(8);
    for (const totals of totalsByHand.values()) expect(totals.size).toBe(1);
    for (const p of snap.state!.players) {
      expect(p.stack).toBeGreaterThanOrEqual(0);
    }
    controller.dispose();
  });

  it("records a win when the human wins a pot and persists stats shape", async () => {
    const controller = new GameController(config, { rng: makeRng(777), botDelayMs: 0 });
    await playHands(controller, 12);
    const { stats } = controller.getSnapshot();
    expect(stats.handsPlayed).toBe(12);
    expect(stats.handsWon).toBeLessThanOrEqual(stats.handsPlayed);
    expect(stats.showdownsWon).toBeLessThanOrEqual(stats.showdownsSeen);
    expect(Number.isFinite(stats.netChips)).toBe(true);
    controller.dispose();
  });

  it("does not record a lost all-in as a win when the unmatched chips come back", async () => {
    const hu: TableConfig = { ...config, tableSize: 2, opponents: ["calling-station"] };
    const controller = new GameController(hu, { rng: makeRng(3), botDelayMs: 0 });
    controller.startSession(hu);
    let wins = 0;
    let refundedLosses = 0;
    for (let hands = 0; hands < 80; ) {
      await tick();
      const { phase, state, showdown } = controller.getSnapshot();
      if (phase === "showdown") {
        hands += 1;
        const hero = humanPlayer(state!)!;
        const wonContestedPot = showdown!.awards.some(
          (a) => a.eligiblePlayerIds.length > 1 && a.winnerIds.includes("hero"),
        );
        const botFolded = state!.players.some((p) => !p.isHuman && !p.inHand);
        if (wonContestedPot || botFolded) wins += 1;
        else if (hero.stack > 0) refundedLosses += 1;
        controller.nextHand();
      } else if (state && isHumansTurn(state)) {
        const { canBetOrRaise, isBet, maxRaiseTo, canCheck } = humanOptions(state)!;
        controller.humanAction(
          canBetOrRaise
            ? { type: isBet ? "bet" : "raise", playerId: "hero", amount: maxRaiseTo }
            : { type: canCheck ? "check" : "call", playerId: "hero" },
        );
      }
    }
    expect(refundedLosses).toBeGreaterThan(0);
    expect(controller.getSnapshot().stats.handsWon).toBe(wins);
    controller.dispose();
  });

  it("records head-to-head vsBot stats after hands with bot contributions", async () => {
    const controller = new GameController(config, { rng: makeRng(2026), botDelayMs: 0 });
    await playHands(controller, 20);
    const { stats } = controller.getSnapshot();
    expect(stats.handsPlayed).toBe(20);
    // After many hands someone almost always put chips in; vsBot must not stay empty forever.
    const attributed = Object.values(stats.vsBot).reduce((a, b) => a + b, 0);
    expect(Object.keys(stats.vsBot).length).toBeGreaterThan(0);
    expect(Number.isFinite(attributed)).toBe(true);
    // Net chips attributed across bots should equal human net (shares sum to delta each hand).
    expect(attributed).toBeCloseTo(stats.netChips, 5);
    controller.dispose();
  });

  it("keeps playing when the player leaves and sits back down during a bot's turn", async () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let leftDuringBotTurn = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const controller = new GameController(config, { rng: makeRng(seed), botDelayMs: 20 });
      controller.startSession(config);
      if (controller.getSnapshot().thinkingSeat !== null) leftDuringBotTurn += 1;
      controller.leaveTable();
      controller.startSession(config);

      const reachedPlayer = () => {
        const { phase, state } = controller.getSnapshot();
        return phase === "showdown" || (state !== null && isHumansTurn(state));
      };
      for (let i = 0; i < 200 && !reachedPlayer(); i++) await wait(10);
      expect(reachedPlayer(), `seed ${seed} stalled`).toBe(true);
      controller.dispose();
    }
    expect(leftDuringBotTurn).toBeGreaterThan(0);
  });

  it("supports a heads-up session", async () => {
    const hu: TableConfig = { ...config, tableSize: 2, opponents: ["sir-bluffington"] };
    const controller = new GameController(hu, { rng: makeRng(42), botDelayMs: 0 });
    controller.startSession(hu);
    let guard = 0;
    while (controller.getSnapshot().phase !== "showdown") {
      if (++guard > 3000) throw new Error("heads-up hand did not settle");
      await tick();
      const snap = controller.getSnapshot();
      if (snap.state && isHumansTurn(snap.state)) {
        controller.humanAction({ type: "fold", playerId: "hero" });
      }
    }
    expect(controller.getSnapshot().stats.handsPlayed).toBe(1);
    controller.dispose();
  });

  it("escalates blinds in tournament mode and announces the raise", async () => {
    const tourney: TableConfig = { ...config, smallBlind: 1, bigBlind: 2, escalateEvery: 2 };
    const controller = new GameController(tourney, { rng: makeRng(99), botDelayMs: 0 });
    await playHands(controller, 3, tourney); // finish hand 3; blinds raise after hand 2

    // After 2 completed hands the blinds should have doubled at least once.
    expect(controller.blindLevel.bb).toBeGreaterThanOrEqual(4);
    const snap = controller.getSnapshot();
    // The state in play uses the escalated blinds, and a banner announced the raise.
    expect(snap.state?.blinds.bb).toBe(controller.blindLevel.bb);
    expect(snap.message).toMatch(/Blinds up/);
    controller.dispose();
  });

  it("keeps blinds fixed in cash mode", async () => {
    const controller = new GameController(config, { rng: makeRng(5), botDelayMs: 0 });
    await playHands(controller, 5);
    expect(controller.blindLevel).toEqual({ sb: 1, bb: 2 });
    controller.dispose();
  });

  it("surfaces illegal human actions without crashing, then clears the banner", async () => {
    const hu: TableConfig = { ...config, tableSize: 2, opponents: ["rock"] };
    const controller = new GameController(hu, { rng: makeRng(11), botDelayMs: 0 });
    controller.startSession(hu);
    let guard = 0;
    // Keep dealing until the human actually has an action (fold-outs can skip them).
    while (true) {
      if (++guard > 5000) throw new Error("never reached human turn");
      await tick();
      const snap = controller.getSnapshot();
      if (snap.phase === "showdown") {
        controller.nextHand();
        continue;
      }
      if (snap.state && isHumansTurn(snap.state)) break;
    }
    // Raise with no amount is illegal.
    controller.humanAction({ type: "raise", playerId: "hero" });
    expect(controller.getSnapshot().message).toMatch(
      /requires an amount|Illegal|out of bounds|Out of turn/i,
    );
    expect(isHumansTurn(controller.getSnapshot().state!)).toBe(true);

    const hero = humanPlayer(controller.getSnapshot().state!)!;
    const canCheck = controller.getSnapshot().state!.currentBet === hero.committedThisRound;
    controller.humanAction({ type: canCheck ? "check" : "call", playerId: "hero" });
    expect(controller.getSnapshot().message).toBeNull();
    controller.dispose();
  });
});
