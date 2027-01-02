/** True for browser and system shortcuts such as Ctrl+F or Cmd+R, which are never game input. */
export function hasModifier(e: KeyboardEvent): boolean {
  return e.ctrlKey || e.metaKey || e.altKey;
}

/** True when Enter or Space on this element already presses it. */
export function isPressTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLButtonElement || target instanceof HTMLAnchorElement;
}
