import { useEffect } from 'react';
import { useGalleryStore } from '../stores/galleryStore';
import { useImageStore } from '../stores/imageStore';
import { threeDSaveIsBusy } from '../stores/operationStore';
import { useViewStore } from '../stores/viewStore';
import { onMenuCommand } from '../utils/api';
import { keepFocus, returnFocus, topDialog } from '../utils/dialogs';
import { shortcutFor, type Shortcut } from '../utils/shortcuts';
import { openWithPicker } from './openWithPicker';
import { closeShownImage, showGallery, showImage, stepImage } from './useImageLoader';

/** A value being typed belongs to the image it was typed for. */
const finishTyping = () => (document.activeElement as HTMLElement | null)?.blur();

/** Returns whether the key had anything to do. */
function carryOut(shortcut: Shortcut): boolean {
  const images = useImageStore.getState();
  const gallery = useGalleryStore.getState();
  const inGallery = useViewStore.getState().viewMode === 'gallery';
  if (!images.metadata) return false;
  const hasDepth = images.metadata.num_z > 1;

  switch (shortcut.do) {
    case 'image':
      if (images.imageList.length < 2) return false;
      finishTyping();
      void stepImage(shortcut.by);
      return true;
    case 'gallery':
      if (!inGallery) showGallery();
      else if (images.activeImageId) void showImage(images.activeImageId);
      return true;
    case 'z':
      if (!hasDepth || images.showMIP) return false;
      images.setCurrentZ(images.currentZ + shortcut.by);
      return true;
    case 'mip':
      if (inGallery) gallery.setMip(!gallery.mip);
      else if (hasDepth) images.setShowMIP(!images.showMIP);
      return inGallery || hasDepth;
    case 'channel': {
      const { index } = shortcut;
      if (!inGallery) {
        images.toggleChannel(index);
        return index < images.channels.length;
      }
      const channel = gallery.shared ? gallery.look[index] : undefined;
      if (!channel) return false;
      gallery.editLook(
        [{ channel: index, change: { visible: !channel.visible } }],
        images.imageList.map((image) => image.id),
      );
      return true;
    }
  }
}

async function runMenuCommand(command: string): Promise<void> {
  if (threeDSaveIsBusy() || topDialog()) return;
  finishTyping();
  if (command === 'close-image') await closeShownImage();
  if (command === 'open') {
    const { problem } = await openWithPicker();
    if (problem) useImageStore.getState().setLoadError(problem);
  }
}

/**
 * Keys that work anywhere in the window, and the desktop menu's own commands.
 * With a dialog open, all keys are the dialog's.
 */
export function useShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || threeDSaveIsBusy() || topDialog()) return;
      const shortcut = shortcutFor(e, useViewStore.getState().viewMode);
      if (shortcut && carryOut(shortcut)) e.preventDefault();
    };
    window.addEventListener('keydown', keepFocus, true);
    window.addEventListener('focusin', returnFocus);
    window.addEventListener('keydown', onKey);
    const forgetMenu = onMenuCommand((command) => { void runMenuCommand(command); });
    return () => {
      window.removeEventListener('keydown', keepFocus, true);
      window.removeEventListener('focusin', returnFocus);
      window.removeEventListener('keydown', onKey);
      forgetMenu();
    };
  }, []);
}
