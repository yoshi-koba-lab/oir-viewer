import { create } from 'zustand';
import type { FigureRequest } from '../utils/api';
import type { FigureArrangement } from '../utils/figure';

/** How figures are made, kept while the app runs so a series comes out alike. */
export interface FigureOptions {
  arrangement: FigureArrangement;
  perRow: number;
  merge: boolean;
  mergeLabel: string;
  gray: boolean;
  legend: boolean;
  bar: 'none' | 'image' | 'all';
  barText: boolean;
  widthMm: number;
  fontPt: number;
  gapMm: number;
  maxPx: FigureRequest['max_px'];
  format: FigureRequest['format'];
  record: boolean;
}

interface FigureStore {
  options: FigureOptions;
  setOptions: (change: Partial<FigureOptions>) => void;
  /** Labels typed for an image, by its id: gone when the image is closed. */
  imageLabels: Record<string, string>;
  setImageLabel: (id: string, label: string) => void;
  /**
   * Labels typed for the channels, and the images they were typed for. Every
   * file calls its channels CH1, CH2…, so a stain name must never carry over to
   * a figure of other images.
   */
  channelLabels: Record<number, string>;
  labelledFor: readonly string[];
  setChannelLabel: (channel: number, label: string, ids: readonly string[]) => void;
}

/** The channel labels that belong to a figure of these images. */
export function channelLabelsFor(
  { channelLabels, labelledFor }: Pick<FigureStore, 'channelLabels' | 'labelledFor'>,
  ids: readonly string[],
): Record<number, string> {
  return ids.some((id) => labelledFor.includes(id)) ? channelLabels : {};
}

export const useFigureStore = create<FigureStore>((set) => ({
  options: {
    arrangement: 'across',
    perRow: 4,
    merge: true,
    mergeLabel: 'Merge',
    gray: false,
    legend: false,
    bar: 'image',
    barText: true,
    widthMm: 180,
    fontPt: 8,
    gapMm: 1,
    maxPx: null,
    format: 'pdf',
    record: true,
  },
  setOptions: (change) => set((state) => ({ options: { ...state.options, ...change } })),
  imageLabels: {},
  setImageLabel: (id, label) => set((state) => ({
    imageLabels: { ...state.imageLabels, [id]: label },
  })),
  channelLabels: {},
  labelledFor: [],
  setChannelLabel: (channel, label, ids) => set((state) => ({
    channelLabels: { ...channelLabelsFor(state, ids), [channel]: label },
    labelledFor: ids,
  })),
}));
