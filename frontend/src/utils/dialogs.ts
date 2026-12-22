/**
 * A modal dialog keeps the keyboard to itself, as its backdrop does the mouse.
 *
 * Otherwise the focus stays on the button that opened it, or goes on to a tab or
 * tile behind it, where Enter opens another image under the open dialog.
 */

const CONTROLS = 'button, input, select, textarea, a[href], [tabindex]';

/** The dialog on top, or null. All modal ones say so; one opened by another comes later. */
export function topDialog(): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')].at(-1) ?? null;
}

function controlsOf(dialog: HTMLElement): HTMLElement[] {
  return [...dialog.querySelectorAll<HTMLElement>(CONTROLS)].filter((control) => (
    control.tabIndex >= 0 && !control.matches(':disabled') && control.getClientRects().length > 0));
}

/** The focus reached something behind the dialog, e.g. from a click between its controls. */
export function returnFocus(e: FocusEvent): void {
  const dialog = topDialog();
  if (dialog && !dialog.contains(e.target as Node)) controlsOf(dialog)[0]?.focus();
}

/**
 * Tab goes round inside the dialog. And while the focus is still on what opened
 * it, a key takes the focus in and does no more, so Enter does not press twice.
 */
export function keepFocus(e: KeyboardEvent): void {
  const dialog = topDialog();
  const focused = document.activeElement;
  // Escape is for the dialog, combinations are for the menu, and an input method
  // that is composing chooses among its candidates with Tab.
  if (!dialog || !focused || e.isComposing
    || e.key === 'Escape' || e.metaKey || e.ctrlKey || e.altKey) return;
  const controls = controlsOf(dialog);
  let next = controls[0];
  if (focused === document.body || dialog.contains(focused)) {
    if (e.key !== 'Tab' || focused !== controls.at(e.shiftKey ? 0 : -1)) return;
    next = controls.at(e.shiftKey ? -1 : 0)!;
  }
  e.preventDefault();
  e.stopPropagation();
  next?.focus();
}
