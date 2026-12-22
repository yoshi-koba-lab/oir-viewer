import type { ViewMode } from '../stores/viewStore';

/** What a key press asks the viewer to do. */
export type Shortcut =
  | { do: 'image'; by: 1 | -1 }
  | { do: 'z'; by: 1 | -1 }
  | { do: 'channel'; index: number }
  | { do: 'mip' }
  | { do: 'gallery' };

export interface KeyPress {
  key: string;
  code: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  repeat: boolean;
  target: unknown;
}

/** Inputs that take no text, so a letter or digit pressed there means nothing to them. */
const WITHOUT_TEXT = new Set(['range', 'checkbox', 'radio', 'color', 'button']);

/** The shortcut a key press stands for in this view, or null when it is not one. */
export function shortcutFor(e: KeyPress, view: ViewMode): Shortcut | null {
  if (e.code === 'Tab' && e.ctrlKey && !e.altKey && !e.metaKey) {
    return e.repeat ? null : { do: 'image', by: e.shiftKey ? -1 : 1 };
  }
  if (e.ctrlKey || e.altKey || e.metaKey) return null;

  const at = (e.target ?? {}) as { tagName?: string; type?: string; isContentEditable?: boolean };
  const inInput = at.tagName === 'INPUT';
  if (at.tagName === 'SELECT' || at.tagName === 'TEXTAREA' || at.isContentEditable
      || (inInput && !WITHOUT_TEXT.has(at.type ?? ''))) return null;

  // Only where a Z control is on screen: 3D renders the whole stack, and in
  // Compare every panel has its own Z. A focused slider keeps its arrow keys.
  const showsPlane = view === '2d' || view === 'split';
  if (e.key.startsWith('Arrow')) {
    if (!showsPlane || inInput) return null;
    return { do: 'z', by: e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1 };
  }

  // By position, not character: an input method may be on.
  if (e.repeat || e.shiftKey) return null;
  if (e.code === 'KeyG') return { do: 'gallery' };
  if (view === 'compare') return null;
  if (e.code === 'KeyM') return showsPlane || view === 'gallery' ? { do: 'mip' } : null;
  const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
  return digit ? { do: 'channel', index: Number(digit[1]) - 1 } : null;
}
