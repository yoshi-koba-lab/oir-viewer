import { create } from 'zustand';

/** How the overview shows one channel, in every image alike. */
export interface GalleryChannel {
  visible: boolean;
  color: [number, number, number];
  min: number;
  max: number;
}

interface GalleryStore {
  /** Images per row; null = decided by how many are open. */
  columns: number | null;
  mip: boolean;
  /** 0-based plane shown when not a MIP. */
  z: number;
  /** One Min/Max for all images, or each tab's own. */
  shared: boolean;
  look: GalleryChannel[];
  /** The images open when `look` was last edited by hand; empty = never. */
  editedFor: string[];
  selected: ReadonlySet<string>;

  setColumns: (columns: number | null) => void;
  setMip: (mip: boolean) => void;
  setZ: (z: number) => void;
  setShared: (shared: boolean) => void;
  /** Take over a look as the starting point, e.g. the one of the tab on display. */
  adoptLook: (look: GalleryChannel[]) => void;
  /** Add the channels the look has none for yet; those it has stay as they are. */
  completeLook: (look: readonly GalleryChannel[]) => void;
  editLook: (updates: { channel: number; change: Partial<GalleryChannel> }[], openIds: string[]) => void;
  setSelected: (selected: ReadonlySet<string>) => void;
}

/** Outlives the view, so opening one image and coming back changes nothing. */
export const useGalleryStore = create<GalleryStore>((set) => ({
  columns: null,
  mip: true,
  z: 0,
  shared: true,
  look: [],
  editedFor: [],
  selected: new Set(),

  setColumns: (columns) => set({ columns }),
  setMip: (mip) => set({ mip }),
  setZ: (z) => set({ z, mip: false }),
  setShared: (shared) => set({ shared }),
  adoptLook: (look) => set({ look, editedFor: [] }),
  completeLook: (look) => set((state) => ({
    look: [...state.look, ...look.slice(state.look.length)],
  })),
  editLook: (updates, openIds) => set((state) => {
    const look = [...state.look];
    for (const { channel, change } of updates) {
      if (look[channel]) look[channel] = { ...look[channel], ...change };
    }
    return { look, editedFor: openIds };
  }),
  setSelected: (selected) => set({ selected }),
}));
