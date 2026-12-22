import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../'))
      && !/\.[a-z0-9]+$/i.test(specifier)) {
      for (const extension of ['.ts', '.tsx', '.js']) {
        const candidate = new URL(`${specifier}${extension}`, context.parentURL);
        if (existsSync(fileURLToPath(candidate))) {
          return nextResolve(candidate.href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { useImageStore } = await import('../src/stores/imageStore.ts');
const { useGalleryStore } = await import('../src/stores/galleryStore.ts');
const {
  backgroundSettings, channelsForPlane, galleryLook, startingLook, tabChannels, withTabWindows,
} = await import('../src/utils/tabLook.ts');

const metadata = (overrides = {}) => ({
  num_channels: 2,
  bit_depth: 12,
  channel_types: ['fluorescence', 'fluorescence'],
  channel_colors: [[0, 0, 255], [0, 255, 0]],
  channel_ranges: [[100, 3000], []],
  ...overrides,
});

const channel = (overrides = {}) => ({
  visible: true, color: [255, 0, 0], min: 0, max: 4095, autoMin: 0, autoMax: 4095,
  data: null, hasLevels: true, displayMax: 0, controlMax: 0, ...overrides,
});

/** A plane whose own percentiles are far from anything the user set. */
const response = (autoMin, autoMax) => ({
  channels: [0, 1].map((index) => ({
    channel: index, data: new Uint16Array([1, 2, 3, 4]), auto_min: autoMin, auto_max: autoMax,
  })),
});

const windows = (channels) => channels.map((ch) => [ch.min, ch.max]);

beforeEach(() => {
  useImageStore.setState(useImageStore.getInitialState(), true);
  useGalleryStore.setState(useGalleryStore.getInitialState(), true);
});

test('a compared image is shown through the window its tab has, not its own auto levels', () => {
  useImageStore.setState({
    activeImageId: 'A',
    channels: [channel({ min: 200, max: 900 }), channel({ min: 50, max: 700, visible: false })],
    imageViewStates: {
      B: { channels: [channel({ min: 10, max: 20 }), channel({ min: 30, max: 40, color: [1, 2, 3] })] },
    },
  });
  const active = channelsForPlane('A', metadata(), response(7, 77));
  assert.deepEqual(windows(active), [[200, 900], [50, 700]]);
  assert.equal(active[1].visible, false);
  assert.deepEqual(active[0].data, new Uint16Array([1, 2, 3, 4]));

  const background = channelsForPlane('B', metadata(), response(7, 77));
  assert.deepEqual(windows(background), [[10, 20], [30, 40]]);
  assert.deepEqual(background[1].color, [1, 2, 3]);
});

test('stepping through Z keeps the window; only pixels and auto levels move', () => {
  const first = channelsForPlane('A', metadata(), response(7, 77), [
    channel({ min: 300, max: 400 }), channel({ min: 500, max: 600 }),
  ]);
  const next = channelsForPlane('A', metadata(), response(9, 99), first);
  assert.deepEqual(windows(next), [[300, 400], [500, 600]]);
  assert.deepEqual(next.map((ch) => [ch.autoMin, ch.autoMax]), [[9, 99], [9, 99]]);
});

test('an image without a tab state uses the range in the file, and auto only without one', () => {
  assert.equal(tabChannels('new'), null);
  assert.deepEqual(windows(channelsForPlane('new', metadata(), response(7, 77))), [[100, 3000], [7, 77]]);
  // A state from a different channel layout says nothing about this image.
  useImageStore.setState({ imageViewStates: { odd: { channels: [channel({ min: 1, max: 2 })] } } });
  assert.deepEqual(windows(channelsForPlane('odd', metadata(), response(7, 77))), [[100, 3000], [7, 77]]);
});

test('the shared look covers the channels it has, and no image gets more channels than its own', () => {
  const image = { metadata: metadata(), levels: [[7, 77], [8, 88]] };
  const shared = (count) => Array.from({ length: count }, (_, c) => ({
    visible: c !== 1, color: [9, 9, c], min: c, max: 1000 + c,
  }));
  // The tab on display has three channels, this image two: a figure of it must
  // not ask for a third.
  assert.deepEqual(galleryLook(image, null, shared(3)), shared(2));
  // And the other way round, until the look is completed, no channel is missing.
  assert.deepEqual(galleryLook(image, null, shared(1)), [
    shared(1)[0], { visible: true, color: [0, 255, 0], min: 8, max: 88 },
  ]);
  const own = [channel({ min: 5, max: 6 }), channel({ min: 1, max: 2, visible: false })];
  assert.deepEqual(galleryLook(image, own, null), own.map(
    ({ visible, color, min, max }) => ({ visible, color, min, max })));
  // Never on display: the range in the file, and auto only without one.
  assert.deepEqual(windows(galleryLook(image, null, null)), [[100, 3000], [8, 88]]);
});

test('an image with more channels extends the shared look, for every image alike', () => {
  const gallery = () => useGalleryStore.getState();
  useImageStore.setState({
    activeImageId: 'one', channels: [channel({ min: 5, max: 60 })], imageList: [{ id: 'one' }],
  });
  gallery().adoptLook(startingLook());
  gallery().editLook([{ channel: 0, change: { max: 70 } }], ['one']);

  const image = (levels) => ({ metadata: metadata({ channel_ranges: [[], []] }), levels });
  const [B, C] = [image([[1, 2000], [2, 2000]]), image([[1, 4000], [2, 1000]])];
  gallery().completeLook(galleryLook(B, null, null));
  assert.deepEqual(windows(gallery().look), [[5, 70], [2, 2000]], 'the edited channel stays as it is');
  assert.deepEqual(galleryLook(C, null, gallery().look), galleryLook(B, null, gallery().look));

  // Late or twice, it changes nothing any more.
  gallery().completeLook(galleryLook(C, null, null));
  assert.deepEqual(windows(gallery().look), [[5, 70], [2, 2000]]);
  assert.deepEqual(gallery().editedFor, ['one']);
});

test('a panel follows the Min/Max of its tab, and stays the same array while that rests', () => {
  const panel = [channel({ min: 0, max: 2000, visible: false }), channel({ min: 1, max: 2 })];
  const tab = (...windowed) => ({ imageViewStates: { B: { channels: windowed } } });
  useImageStore.setState(tab(channel({ min: 0, max: 1000 }), channel({ min: 1, max: 2 })));
  const followed = withTabWindows('B', panel);
  assert.deepEqual(windows(followed), [[0, 1000], [1, 2]]);
  assert.equal(followed[0].visible, false, 'what the panel shows is its own affair');
  assert.equal(withTabWindows('B', followed), followed);

  assert.equal(withTabWindows('never displayed', panel), panel);
  useImageStore.setState(tab(channel({ max: 9 })));
  assert.equal(withTabWindows('B', panel), panel, 'another channel layout');
  useImageStore.setState(tab(channel({ max: 9, hasLevels: false }), channel({ min: 1, max: 2 })));
  assert.equal(withTabWindows('B', panel), panel, 'no window yet');
});

test('saving a tab in the background keeps its rotation', () => {
  const saved = {
    channels: [channel({ min: 1, max: 2 })], currentZ: 3, currentT: 0, showMIP: true,
  };
  const orientation = { rotation: 90, flipH: false, flipV: true };
  assert.deepEqual(backgroundSettings(saved, { orientation }), {
    channels: [{ color: [255, 0, 0], min: 1, max: 2, visible: true }],
    currentZ: 3,
    currentT: 0,
    showMIP: true,
    orientation,
  });
});
