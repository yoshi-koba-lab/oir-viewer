import { useEffect, useRef } from 'react';
import { useImageStore } from '../stores/imageStore';
import { threeDSaveIsBusy, useOperationStore } from '../stores/operationStore';
import { showImage, closeImageById } from '../hooks/useImageLoader';
import { useReorderDrag } from '../hooks/useReorderDrag';
import { shortenName } from '../utils/fileManager';

export function FileTabBar() {
  const imageList = useImageStore((s) => s.imageList);
  const activeImageId = useImageStore((s) => s.activeImageId);
  const threeDSaveBusy = useOperationStore((s) => !!s.threeDSave);
  const activeRef = useRef<HTMLDivElement>(null);
  const {
    draggingId, dropTarget, dropAtEnd, dragSource, dropZone,
  } = useReorderDrag();

  // Keep the active tab visible: with many files open it can otherwise sit
  // off-screen in the scroll container with no indication of which is current.
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeImageId, imageList.length]);

  if (imageList.length <= 1) return null;

  return (
    <div
      className="bg-[var(--bg-primary)] border-b border-[var(--border)] flex items-center overflow-x-auto scrollbar-thin"
      onDragOver={(e) => {
        // Allow a drop in the bar's empty tail; it means "after the last tab".
        if (draggingId) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!draggingId) return;
        e.preventDefault();
        dropAtEnd();
      }}
    >
      {imageList.map((img) => {
        const isActive = img.id === activeImageId;
        const isDragging = img.id === draggingId;
        const indicator = dropTarget?.id === img.id
          ? (dropTarget.before ? 'border-l-2 border-l-[var(--accent)]' : 'border-r-2 border-r-[var(--accent)]')
          : '';
        return (
          <div
            key={img.id}
            ref={isActive ? activeRef : undefined}
            draggable={!threeDSaveBusy}
            {...dragSource(img.id)}
            {...dropZone(img.id)}
            className={`group flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer border-r border-[var(--border)] shrink-0 transition-colors ${
              isActive
                ? 'bg-[var(--bg-secondary)] text-[var(--text-primary)] border-b-2 border-b-[var(--accent)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]'
            } ${isDragging ? 'opacity-40' : ''} ${indicator}`}
            onClick={() => { if (!threeDSaveIsBusy()) void showImage(img.id); }}
            title={`${img.filename} (${img.width}×${img.height}, ${img.num_channels}ch, Z${img.num_z}${img.num_t > 1 ? `, T${img.num_t}` : ''})\nCtrl+Tab で次の画像、ドラッグで並べ替え`}
          >
            <span className="font-mono whitespace-nowrap">{shortenName(img.filename)}</span>
            <button
              onClick={(e) => {
                e.stopPropagation();
                if (!threeDSaveIsBusy()) void closeImageById(img.id);
              }}
              disabled={threeDSaveBusy}
              className="w-4 h-4 rounded flex items-center justify-center text-[10px] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-red-500/30 hover:text-red-300 transition-all"
              title={`Close ${img.filename}`}
              aria-label={`Close ${img.filename}`}
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}
