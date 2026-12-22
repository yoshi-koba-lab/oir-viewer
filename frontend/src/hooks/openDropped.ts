import { locateDroppedFiles, resolveDrop } from '../utils/api';
import { useImageStore } from '../stores/imageStore';
import { usePlateStore } from '../stores/plateStore';
import {
  openPathBatch, showDefaultViewForActiveImage, uploadFileBatch,
} from './useImageLoader';

/** A drop that opens more images than this asks first; each one is a full read. */
export const LARGE_DROP_COUNT = 40;

/**
 * Open what was dropped: originals in place, folders by their contents, and an
 * acquisition folder in the plate dialog.
 *
 * Only a file the shell cannot locate is uploaded. That is every file in a plain
 * browser, and in the desktop app something dragged out of a web page.
 */
export async function openDropped(
  files: readonly File[],
  confirmMany: (count: number) => Promise<boolean>,
): Promise<void> {
  const { paths, uploads } = locateDroppedFiles(files);
  const notes: string[] = [];
  // What is on screen was about an earlier drop.
  useImageStore.getState().setLoadError(null);
  let lastOpenedId: string | null = null;

  if (paths.length > 0) {
    const resolved = await resolveDrop(paths);
    notes.push(...resolved.skipped.map(({ name, reason }) => `${name}: ${reason}`));
    const [plate, ...otherPlates] = resolved.plates;
    if (otherPlates.length > 0) {
      notes.push('プレートの撮影フォルダは1つずつ開いてください（最初の1つだけ読み込みます）');
    }
    if (resolved.files.length > 0
        && (resolved.files.length <= LARGE_DROP_COUNT
          || await confirmMany(resolved.files.length))) {
      const result = await openPathBatch(resolved.files);
      lastOpenedId = result.lastOpenedId ?? lastOpenedId;
      notes.unshift(...result.failures.map(({ label, message }) => `${label}: ${message}`));
    }
    if (plate) usePlateStore.getState().requestFolder(plate);
  }

  if (uploads.length > 0) {
    const result = await uploadFileBatch(uploads);
    lastOpenedId = result.lastOpenedId ?? lastOpenedId;
    notes.push(...result.failures.map(({ label, message }) => `${label}: ${message}`));
  }

  if (lastOpenedId) showDefaultViewForActiveImage(lastOpenedId);
  // Last, because starting an open clears the message shown before it.
  if (notes.length > 0) useImageStore.getState().setLoadError(notes.join('\n'));
}
