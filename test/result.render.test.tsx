// @vitest-environment happy-dom
import { act } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freshDeck, strToCard } from "../src/engine/cards.ts";
import { settleHand } from "../src/engine/game.ts";
import { createHand } from "../src/engine/hand.ts";
import { DEFAULT_CONFIG } from "../src/game/config.ts";
import { GameController, type Snapshot } from "../src/game/controller.ts";
import { Table } from "../src/ui/Table.tsx";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const controller = new GameController(DEFAULT_CONFIG);

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

/** The hero bets 200 with kings; the bot calls all-in for 60 with aces and wins. */
function lostWithUncalledBet(): Snapshot {
  const seat = (id: string, name: string, isHuman: boolean, seatIndex: number) => ({
    id,
    name,
    isHuman,
    personalityId: isHuman ? ("human" as const) : ("rock" as const),
    stack: 200,
    seatIndex,
  });
  const hand = createHand(
    [seat("hero", "You", true, 0), seat("bot0", "Rock", false, 1)],
    freshDeck(),
    {
      blinds: { sb: 1, bb: 2, ante: 0 },
      button: 0,
      handNumber: 1,
    },
  );
  const [hero, bot] = hand.players;
  const { state, result } = settleHand({
    ...hand,
    board: ["2c", "7d", "9s", "Jh", "3c"].map(strToCard),
    players: [
      { ...hero!, holeCards: ["Kh", "Kd"].map(strToCard), stack: 0, committedTotal: 200 },
      { ...bot!, holeCards: ["Ah", "Ad"].map(strToCard), stack: 0, committedTotal: 60 },
    ],
  });
  return { ...controller.getSnapshot(), phase: "showdown", state, showdown: result, handNumber: 1 };
}

describe("hand result", () => {
  beforeEach(async () => {
    const snap = lostWithUncalledBet();
    await act(async () => root.render(<Table controller={controller} snap={snap} />));
  });

  it("does not call a lost hand a win when an uncalled bet comes back", () => {
    expect(container.querySelector(".posthand-title")?.textContent).toBe("Hand complete.");
    const pots = [...container.querySelectorAll(".pot-award-label")].map((el) => el.textContent);
    expect(pots).toEqual(["Pot", "Uncalled bet returned"]);
    expect(container.querySelector(".seat--hero")?.className).not.toContain("seat--winner");
    expect(container.querySelector("[aria-live]")?.textContent).toContain("Winner: Rock.");
  });

  it("keeps showing and announcing the pot after it is paid out", () => {
    expect(container.querySelector("[aria-live]")?.textContent).toContain("Pot 260.");
    expect(container.querySelector(".pot")?.getAttribute("aria-label")).toBe("Pot 260");
  });
});
