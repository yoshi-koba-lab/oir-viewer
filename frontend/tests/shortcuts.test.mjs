import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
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

const { shortcutFor } = await import('../src/utils/shortcuts.ts');
const { useImageStore } = await import('../src/stores/imageStore.ts');
const { useViewStore } = await import('../src/stores/viewStore.ts');
const {
  closeShownImage, showGallery, showImage, stepImage,
} = await import('../src/hooks/useImageLoader.ts');

const press = (code, change = {}) => ({
  key: code.startsWith('Arrow') || code === 'Tab' ? code : 'Process',
  code,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  repeat: false,
  target: { tagName: 'DIV' },
  ...change,
});
const input = (type) => ({ tagName: 'INPUT', type });

test('Ctrl+Tab goes through the images in every view, even from a text field', () => {
  for (const view of ['2d', '3d', 'split', 'compare', 'gallery']) {
    const target = input('text');
    assert.deepEqual(shortcutFor(press('Tab', { ctrlKey: true, target }), view), { do: 'image', by: 1 });
    assert.deepEqual(
      shortcutFor(press('Tab', { ctrlKey: true, shiftKey: true, target }), view),
      { do: 'image', by: -1 },
    );
  }
  assert.equal(shortcutFor(press('Tab'), '2d'), null, 'plain Tab moves the focus');
  assert.equal(shortcutFor(press('Tab', { ctrlKey: true, repeat: true }), '2d'), null);
});

test('letters and digits are left alone where they can be typed', () => {
  for (const target of [input('text'), input('number'), input('search'), { tagName: 'INPUT' },
    { tagName: 'TEXTAREA' }, { tagName: 'SELECT' }, { tagName: 'DIV', isContentEditable: true }]) {
    for (const code of ['Digit1', 'KeyM', 'KeyG', 'ArrowUp']) {
      assert.equal(shortcutFor(press(code, { target }), '2d'), null, `${code} in ${target.tagName}`);
    }
  }
  for (const type of ['range', 'checkbox', 'color']) {
    assert.deepEqual(shortcutFor(press('Digit3', { target: input(type) }), '2d'), { do: 'channel', index: 2 });
  }
  for (const modifier of ['metaKey', 'ctrlKey', 'altKey']) {
    assert.equal(shortcutFor(press('Digit1', { [modifier]: true }), '2d'), null);
  }
});

test('arrow keys step Z only where one plane is shown and no slider has the focus', () => {
  const by = (code, view, change) => shortcutFor(press(code, change), view)?.by ?? null;
  for (const view of ['2d', 'split']) {
    assert.deepEqual(
      ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'].map((code) => by(code, view)),
      [-1, -1, 1, 1],
    );
    assert.equal(by('ArrowDown', view, { repeat: true }), 1, 'held down');
  }
  for (const view of ['3d', 'compare', 'gallery']) assert.equal(by('ArrowDown', view), null);
  assert.equal(by('ArrowDown', '2d', { target: input('range') }), null);
});

test('a key does nothing in a view that has nothing for it', () => {
  const does = (code, view) => shortcutFor(press(code), view)?.do ?? null;
  const views = ['2d', 'split', '3d', 'gallery', 'compare'];
  assert.deepEqual(views.map((view) => does('KeyG', view)), Array(5).fill('gallery'));
  assert.deepEqual(views.map((view) => does('KeyM', view)), ['mip', 'mip', null, 'mip', null]);
  assert.deepEqual(views.map((view) => does('Numpad9', view)), [...Array(4).fill('channel'), null]);
  assert.equal(does('Digit0', '2d'), null);
  assert.equal(does('KeyX', '2d'), null);
});

const originalFetch = globalThis.fetch;
let open;
let requests;

let depth;
let broken;

const metadata = (id) => ({
  id, filename: `${id}.oir`, source_path: `/data/${id}.oir`,
  source_identity: `${id}-identity`, source_revision: `${id}-revision`,
  num_channels: 1, num_z: depth, num_t: 1, width: 2, height: 2,
  pixel_size_x: 1, pixel_size_y: 1, pixel_size_z: 1,
  channel_names: ['Ch0'], channel_types: ['fluorescence'], channel_colors: [[0, 255, 0]],
  channel_ranges: [[10, 100]], bit_depth: 12,
});
const list = (active) => open.map((id) => ({ ...metadata(id), active: id === active }));

function plane() {
  const buffer = new ArrayBuffer(12 + 8 + 8);
  new Int32Array(buffer, 0, 5).set([2, 2, 1, 1, 100]);
  return new Response(buffer);
}

beforeEach(() => {
  useImageStore.setState(useImageStore.getInitialState(), true);
  useViewStore.setState(useViewStore.getInitialState(), true);
  open = ['A', 'B', 'C', 'D'];
  requests = [];
  depth = 1;
  broken = null;
  let active = 'A';
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    const id = /\/api\/images\/([A-D])/.exec(path)?.[1];
    if (path.endsWith('/activate')) {
      if (id === broken) return new Response('gone', { status: 500 });
      requests.push(`show ${id}`);
      active = id;
      return Response.json(metadata(id));
    }
    if (options.method === 'DELETE') {
      requests.push(`close ${id}`);
      open = open.filter((other) => other !== id);
      [active] = open;
      return Response.json({ closed: id, active_id: active });
    }
    if (path.startsWith('/api/metadata')) {
      return Response.json(metadata(new URL(path, 'http://x').searchParams.get('id')));
    }
    if (path.endsWith('/view-settings')) return Response.json({ found: false, reason: 'none' });
    if (path.startsWith('/api/image/all-channels-bin')) return plane();
    if (path === '/api/images') return Response.json(list(active));
    throw new Error(`unexpected request: ${options.method ?? 'GET'} ${path}`);
  };
  const store = useImageStore.getState();
  store.setActiveImageId('A');
  store.setMetadata(metadata('A'));
  store.initChannels(1);
  store.setImageList(list('A'));
});
afterEach(() => { globalThis.fetch = originalFetch; });

const shown = () => useImageStore.getState().activeImageId;

test('stepping goes round, and faster than images open it leaves out those in between', async () => {
  await stepImage(1);
  assert.equal(shown(), 'B');
  await Promise.all([stepImage(1), stepImage(1), stepImage(1)]);
  assert.equal(shown(), 'A', 'B → C → D → A');
  assert.deepEqual(requests, ['show B', 'show C', 'show A'], 'D was never opened');
  await stepImage(-1);
  assert.equal(shown(), 'D');
});

test('an image left in 3D for the gallery comes back in 3D, whatever is shown in between', async () => {
  depth = 5;
  const view = () => useViewStore.getState().viewMode;
  await stepImage(1);
  await stepImage(-1);
  useViewStore.getState().setViewMode('3d');

  showGallery();
  await showImage('A');
  assert.deepEqual([shown(), view()], ['A', '3d'], 'straight back');
  showGallery();
  await showImage('B');
  await showImage('A');
  assert.deepEqual([shown(), view()], ['A', '3d'], 'after another image');

  showGallery();
  broken = 'C';
  await showImage('C');
  assert.deepEqual([shown(), view()], ['A', '3d'], 'after one that would not open');

  useViewStore.getState().setViewMode('2d');
  showGallery();
  await showImage('B');
  await showImage('A');
  assert.deepEqual([shown(), view()], ['A', '2d'], 'and 2D chosen by hand stays 2D');
});

test('the close key closes the image on display, once', async () => {
  await Promise.all([closeShownImage(), closeShownImage()]);
  assert.deepEqual(requests, ['close A']);
  assert.equal(shown(), 'B');
  for (const view of ['gallery', 'compare']) {
    useViewStore.getState().setViewMode(view);
    await closeShownImage();
  }
  assert.deepEqual(requests, ['close A'], 'a page of several images shows none in particular');
});
