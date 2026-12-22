import { threeDSaveIsBusy } from '../stores/operationStore';
import { chooseFiles, pickedFileInput } from '../utils/api';
import {
  openPathBatch, showDefaultViewForActiveImage, uploadFileBatch,
} from './useImageLoader';

/**
 * Let the user pick files, and open them. `opened` is false when nothing was
 * chosen; `problem` says which files failed, or that the picker did.
 */
export async function openWithPicker(): Promise<{ opened: boolean; problem: string | null }> {
  const nothing = { opened: false, problem: null };
  if (threeDSaveIsBusy()) return nothing;
  try {
    const picked = await chooseFiles();
    if (threeDSaveIsBusy() || picked.cancelled) return nothing;
    const selected = pickedFileInput(picked);
    if (!selected) {
      // Not a cancel, but nothing came back either. Silence here is how a
      // broken picker looks identical to a working one.
      return {
        opened: false,
        problem: 'ファイルが選択されませんでした（ファイル選択ダイアログから何も返りませんでした）',
      };
    }
    // The desktop picker returns paths; a plain browser returns File objects,
    // which must go through the upload endpoint instead.
    // Present only the last successful image. Mounting Maximum-quality 3D
    // for every intermediate file would overlap several GB-scale loads.
    const { lastOpenedId, failures } = selected.kind === 'files'
      ? await uploadFileBatch(selected.files)
      : await openPathBatch(selected.paths);
    if (lastOpenedId) showDefaultViewForActiveImage(lastOpenedId);
    return {
      opened: true,
      problem: failures.map(({ label, message }) => `${label}: ${message}`).join('\n') || null,
    };
  } catch (e) {
    return {
      opened: false,
      problem: e instanceof Error ? e.message : 'Failed to open the file picker',
    };
  }
}
