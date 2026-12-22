import {
  channelsFromMetadata, channelWithPixels, useImageStore,
  type ChannelState, type ImageViewState, type PreparedChannelResponse,
} from '../stores/imageStore';
import type { GalleryChannel } from '../stores/galleryStore';
import type { ImageListItem, ImageMetadata, Overview, SavedImageView } from './api';
import { buildBulkPlan, describeBulkResult, type BulkChannelValue } from './bulkChannels';
import { normalizeOrientation } from './orientation';
import { scheduleSettingsSave } from './settingsStore';

/**
 * How an open image is shown in its own tab, for the views that show several
 * images at once.
 *
 * Those views used to stretch every plane to its own percentiles. Two images
 * then differed in brightness because of the stretch, not because of the
 * sample, and nothing the user had set in the tabs was visible.
 */

/** The channel setup a tab holds, on screen or not; null if never displayed. */
export function tabChannels(id: string): readonly ChannelState[] | null {
  const state = useImageStore.getState();
  const channels = id === state.activeImageId
    ? state.channels : state.imageViewStates[id]?.channels;
  return channels && channels.length > 0 ? channels : null;
}

/** One look for all open images: the tab on display, then tabs with more channels. */
export function startingLook(): GalleryChannel[] {
  const { imageList, activeImageId } = useImageStore.getState();
  const look: GalleryChannel[] = [];
  for (const id of [activeImageId, ...imageList.map((image) => image.id)]) {
    for (const channel of (id && tabChannels(id)?.slice(look.length)) || []) {
      const { visible, color, min, max } = channel;
      look.push({ visible, color, min, max });
    }
  }
  return look;
}

/**
 * How the gallery, and a figure made from it, show one image: each channel in the
 * `shared` look, or without one as in the image's own tab. A tab that was never
 * on display looks as it would on opening.
 *
 * A channel the shared look has nothing for is shown as in the tab too. The
 * gallery completes the look at once, so that no two images differ for long.
 */
export function galleryLook(
  { metadata, levels }: Pick<Overview, 'metadata' | 'levels'>,
  own: readonly ChannelState[] | null,
  shared: readonly GalleryChannel[] | null,
): GalleryChannel[] {
  return (own ?? channelsFromMetadata(metadata)).map((channel, c) => {
    if (shared?.[c]) return shared[c];
    const { visible, color } = channel;
    const [min, max] = channel.hasLevels ? [channel.min, channel.max] : levels[c];
    return { visible, color, min, max };
  });
}

/**
 * Channels carrying `response`'s pixels, in the look of `current` (what a view
 * already shows for this image), else of the tab, else of the file itself. Only
 * a channel nobody has given a window takes the plane's own auto levels.
 */
export function channelsForPlane(
  id: string,
  metadata: ImageMetadata,
  response: PreparedChannelResponse,
  current?: readonly ChannelState[],
): ChannelState[] {
  const established = current ?? tabChannels(id);
  const base = established?.length === metadata.num_channels
    ? established : channelsFromMetadata(metadata);
  return base.map((channel, index) => {
    const plane = response.channels.find((item) => item.channel === index);
    return plane
      ? channelWithPixels(channel, plane.data, plane.auto_min, plane.auto_max, metadata.bit_depth)
      : { ...channel, data: null };
  });
}

/**
 * `channels` through the Min/Max their tab has now, which can change while a view
 * of several images is open. The same array if nothing changed.
 */
export function withTabWindows(
  id: string,
  channels: readonly ChannelState[],
): readonly ChannelState[] {
  const tab = tabChannels(id);
  if (tab?.length !== channels.length) return channels;
  const moved = channels.map(({ min, max }, c) => (
    tab[c].hasLevels && (tab[c].min !== min || tab[c].max !== max)));
  return !moved.includes(true) ? channels : channels.map((channel, c) => (
    moved[c] ? { ...channel, min: tab[c].min, max: tab[c].max } : channel));
}

/**
 * The complete settings record of a tab that is not on screen.
 *
 * A record replaces the stored one whole, so it has to carry everything the
 * active tab's own save carries. Leaving the orientation out stored the image
 * as unrotated.
 */
export function backgroundSettings(
  saved: ImageViewState,
  item: Pick<ImageListItem, 'orientation'>,
): SavedImageView {
  return {
    channels: saved.channels.map((channel) => ({
      color: channel.color, min: channel.min, max: channel.max, visible: channel.visible,
    })),
    currentZ: saved.currentZ,
    currentT: saved.currentT,
    showMIP: saved.showMIP,
    orientation: normalizeOrientation(item.orientation),
  };
}

/**
 * Give several tabs the same Min/Max and store it for each, as if every one had
 * been edited while on display. Returns what was done, in words.
 */
export function applyRangesToTabs(
  items: readonly ImageListItem[],
  values: BulkChannelValue[],
  onSaveError: (message: string) => void,
): string {
  const plans = buildBulkPlan(items.map((item) => ({
    id: item.id,
    filename: item.filename,
    numChannels: item.num_channels,
    hasState: tabChannels(item.id) !== null,
  })), values);
  const failed: string[] = [];
  for (const plan of plans) {
    if (plan.updates.length === 0) continue;
    if (!useImageStore.getState().applyChannelRanges(plan.id, plan.updates)) {
      failed.push(plan.filename);
      continue;
    }
    // The tab on display is stored by its own watcher.
    const { activeImageId, imageViewStates } = useImageStore.getState();
    const item = items.find((image) => image.id === plan.id);
    const saved = imageViewStates[plan.id];
    if (plan.id === activeImageId || !saved || !item) continue;
    scheduleSettingsSave(plan.id, backgroundSettings(saved, item), () => {
      onSaveError(`${plan.filename}: 表示設定の保存に失敗しました。`);
    });
  }
  return describeBulkResult(plans)
    + (failed.length ? ` ${failed.join('、')} は状態が無く適用できませんでした。` : '');
}
