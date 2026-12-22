import { useState, type DragEvent } from 'react';
import { useImageStore } from '../stores/imageStore';
import { threeDSaveIsBusy } from '../stores/operationStore';
import { isSameSetReordered, reorderedIds } from '../utils/fileManager';
import { reorderOpenImages } from './useImageLoader';

/** Where a drag would drop relative to the image under the pointer. */
interface DropTarget {
  id: string;
  before: boolean;
}

/**
 * Drag one open image before or after another. The tab bar and the gallery show
 * the same order, so both change it through this.
 */
export function useReorderDrag() {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);

  const endDrag = () => {
    setDraggingId(null);
    setDropTarget(null);
  };

  const dropOn = async (target: DropTarget) => {
    const dragged = draggingId;
    endDrag();
    if (!dragged) return;
    const { imageList, setLoadError } = useImageStore.getState();
    const current = imageList.map((image) => image.id);
    const next = reorderedIds(current, dragged, target.id, target.before);
    if (!isSameSetReordered(current, next)) return;
    try {
      await reorderOpenImages(next);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    }
  };

  /** Which half of the element the pointer is on decides the side. */
  const isBefore = (e: DragEvent) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return e.clientX < rect.left + rect.width / 2;
  };

  return {
    draggingId,
    dropTarget: dropTarget?.id === draggingId ? null : dropTarget,
    /** Take a drop past the last image; it means "after the last one". */
    dropAtEnd: () => {
      const { imageList } = useImageStore.getState();
      const last = imageList[imageList.length - 1];
      if (last) void dropOn({ id: last.id, before: false });
    },
    dragSource: (id: string) => ({
      onDragStart: (e: DragEvent) => {
        if (threeDSaveIsBusy()) { e.preventDefault(); return; }
        setDraggingId(id);
        e.dataTransfer.effectAllowed = 'move';
        // Some browsers need data for the drag to start at all.
        e.dataTransfer.setData('text/plain', id);
      },
      onDragEnd: endDrag,
    }),
    dropZone: (id: string) => ({
      onDragOver: (e: DragEvent) => {
        if (!draggingId || draggingId === id) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        const before = isBefore(e);
        if (dropTarget?.id !== id || dropTarget.before !== before) setDropTarget({ id, before });
      },
      onDrop: (e: DragEvent) => {
        if (!draggingId) return;
        e.preventDefault();
        e.stopPropagation();
        void dropOn({ id, before: isBefore(e) });
      },
    }),
  };
}
