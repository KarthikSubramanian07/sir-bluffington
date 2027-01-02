// @vitest-environment happy-dom
import { act } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeRng } from "../src/engine/rng.ts";
import type { Action } from "../src/engine/types.ts";
import { DEFAULT_CONFIG, type TableConfig } from "../src/game/config.ts";
import { GameController } from "../src/game/controller.ts";
import { type HumanOptions, isHumansTurn } from "../src/game/selectors.ts";
import { useGame } from "../src/game/useGame.ts";
import { ActionBar } from "../src/ui/ActionBar.tsx";
import { Table } from "../src/ui/Table.tsx";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
});

/** Press a key on whatever has focus. Like a browser, Enter or Space also clicks a button. */
async function press(key: string, modifiers: KeyboardEventInit = {}) {
  await act(async () => {
    const target = document.activeElement ?? document.body;
    const event = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...modifiers,
    });
    const allowed = target.dispatchEvent(event);
    if (allowed && (key === "Enter" || key === " ") && target instanceof HTMLButtonElement) {
      target.click();
    }
  });
}

const query = <T extends HTMLElement>(selector: string) => container.querySelector<T>(selector);

const OPTIONS: HumanOptions = {
  legal: [],
  toCall: 10,
  pot: 30,
  minRaiseTo: 20,
  maxRaiseTo: 200,
  canCheck: false,
  canBetOrRaise: true,
  isBet: false,
  stack: 200,
  currentBet: 10,
};

describe("action bar keys", () => {
  async function renderBar(options: Partial<HumanOptions> = {}) {
    const onAction = vi.fn<(a: Action) => void>();
    await act(async () =>
      root.render(<ActionBar options={{ ...OPTIONS, ...options }} onAction={onAction} />),
    );
    return onAction;
  }

  it.each(["ctrlKey", "metaKey", "altKey"])("leaves %s shortcuts to the browser", async (mod) => {
    const onAction = await renderBar();
    for (const key of ["f", "c", "r", "a"]) await press(key, { [mod]: true });
    expect(onAction).not.toHaveBeenCalled();
    expect(query(".raise-panel")).toBeNull();
  });

  it("goes back without raising when Enter is pressed on the back button", async () => {
    const onAction = await renderBar();
    await press("r");
    query(".raise-back")!.focus();
    await press("Enter");
    expect(onAction).not.toHaveBeenCalled();
    expect(query(".raise-panel")).toBeNull();
  });

  it("raises exactly once when Enter is pressed on the raise button", async () => {
    const onAction = await renderBar();
    await press("r");
    query(".raise-panel .btn--primary")!.focus();
    await press("Enter");
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("confirms with Enter and folds with F while the slider has focus", async () => {
    const onAction = await renderBar();
    await press("r");
    query(".raise-slider")!.focus();
    await press("Enter");
    expect(onAction).toHaveBeenLastCalledWith({ type: "raise", playerId: "hero", amount: 20 });
    await press("f");
    expect(onAction).toHaveBeenLastCalledWith({ type: "fold", playerId: "hero" });
  });

  it("confirms with Enter even if another button had focus when the panel opened", async () => {
    const onAction = await renderBar();
    const other = document.createElement("button");
    document.body.appendChild(other);
    other.focus();
    await press("r");
    await press("Enter");
    other.remove();
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("goes all-in with A, and only with A, when all-in is the only raise", async () => {
    const onAction = await renderBar({ minRaiseTo: 15, maxRaiseTo: 15 });
    await press("r");
    await press("Enter");
    expect(onAction).not.toHaveBeenCalled();
    await press("a");
    expect(onAction).toHaveBeenCalledWith({ type: "raise", playerId: "hero", amount: 15 });
  });
});

describe("table keys", () => {
  const headsUp: TableConfig = { ...DEFAULT_CONFIG, tableSize: 2, opponents: ["rock"] };
  let controller: GameController;

  function Live() {
    const snap = useGame(controller);
    return snap.phase === "config" ? null : <Table controller={controller} snap={snap} />;
  }

  async function playUntil(done: () => boolean) {
    for (let i = 0; i < 500 && !done(); i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
        if (done()) return;
        const { phase, state } = controller.getSnapshot();
        if (phase === "showdown") controller.nextHand();
        else if (state && isHumansTurn(state)) {
          controller.humanAction({ type: "fold", playerId: "hero" });
        }
      });
    }
    expect(done()).toBe(true);
  }

  beforeEach(async () => {
    controller = new GameController(headsUp, { rng: makeRng(4), botDelayMs: 0 });
    controller.startSession(headsUp);
    await act(async () => root.render(<Live />));
  });
  afterEach(() => controller.dispose());

  it("leaves Ctrl+P to the browser and pauses on P, including from the slider", async () => {
    await playUntil(() => {
      const { state } = controller.getSnapshot();
      return state !== null && isHumansTurn(state);
    });
    await press("p", { ctrlKey: true });
    expect(controller.getSnapshot().paused).toBe(false);
    await press("r");
    query(".raise-slider")!.focus();
    await press("p");
    expect(controller.getSnapshot().paused).toBe(true);
  });

  it("starts the result on Next hand, where Enter deals exactly one hand", async () => {
    await playUntil(() => controller.getSnapshot().phase === "showdown");
    expect(document.activeElement?.textContent).toContain("Next hand");
    const { handNumber } = controller.getSnapshot();
    await press("Enter");
    expect(controller.getSnapshot().handNumber).toBe(handNumber + 1);
  });

  it.each(["Enter", " "])("leaves the table when %j is pressed on Leave table", async (key) => {
    await playUntil(() => controller.getSnapshot().phase === "showdown");
    query(".posthand .btn--ghost")!.focus();
    await press(key);
    expect(controller.getSnapshot().phase).toBe("config");
  });
});
