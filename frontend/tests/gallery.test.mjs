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

const {
  autoColumns, blockSize, clickSelection, commonWindows, widenSeen,
} = await import('../src/utils/gallery.ts');
const {
  clearOverviews, overviewKey, overviewRequest, requestOverview,
} = await import('../src/utils/overviewCache.ts');

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Every request waits until the test answers it. */
let pending;
beforeEach(() => {
  pending = [];
  globalThis.fetch = (url) => new Promise((resolve) => {
    pending.push({ url, answer: (value = 7) => resolve(response(value)) });
  });
});

function response(value) {
  const header = new TextEncoder().encode(JSON.stringify({
    image: { id: 'x' }, width: 2, height: 1, levels: [[1, 2]], maxima: [value],
  }).padEnd(100));
  const body = new Uint8Array(4 + header.length + 4);
  new DataView(body.buffer).setUint32(0, header.length, true);
  body.set(header, 4);
  new DataView(body.buffer).setUint16(4 + header.length, value, true);
  return { ok: true, arrayBuffer: async () => body.buffer };
}

const image = (id, overrides = {}) => ({
  id, source_revision: 'r1', num_z: 5, num_t: 1, orientation: undefined, ...overrides,
});
const ask = (item, plane) => {
  const request = overviewRequest(item, { mip: false, z: 0, t: 0, ...plane });
  return requestOverview(overviewKey(item, request), request);
};

test('one window for all images never clips what an image shows under its own Auto', () => {
  assert.deepEqual(commonWindows([
    [[90, 2400], [15, 900]],
    [[120, 1800], [40, 1200], [0, 50]],
  ]), [[90, 2400], [15, 1200], [0, 50]]);
  assert.deepEqual(commonWindows([]), []);
});

test('the shared controls fit every image seen, and are named after one that has the channel', () => {
  const image = (maxima, names) => ({
    maxima, metadata: { num_channels: maxima.length, channel_names: names },
  });
  let seen = { maxima: [], widest: null };
  seen = widenSeen(seen, image([200], ['CH1']));
  seen = widenSeen(seen, image([90, 4000], ['CH1', 'CH3']));
  assert.deepEqual(seen.maxima, [200, 4000]);
  assert.deepEqual(seen.widest.channel_names, ['CH1', 'CH3']);
  assert.equal(widenSeen(seen, image([150, 30], ['X', 'Y'])), seen, 'nothing to widen');
  assert.deepEqual(widenSeen(seen, image([300], ['X'])).maxima, [300, 4000]);
  assert.equal(widenSeen(seen, image([300], ['X'])).widest, seen.widest);
});

test('tiles stay large, and no block is averaged that the screen could show in detail', () => {
  assert.deepEqual([1, 2, 4, 6, 9, 12, 16, 27].map(autoColumns), [1, 2, 2, 3, 3, 4, 4, 5]);
  assert.deepEqual([[600, 2], [300, 2], [250, 2], [300, 1], [120, 1], [10, 1], [0, 1]]
    .map(([px, dpr]) => blockSize(1024, px, dpr)), [1, 1, 2, 3, 8, 16, 16]);
});

test('a click toggles one image and Shift takes the range', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const one = clickSelection(ids, new Set(), 'b', null, false);
  assert.deepEqual([...one], ['b']);
  assert.deepEqual([...clickSelection(ids, one, 'b', 'b', false)], []);
  assert.deepEqual([...clickSelection(ids, one, 'd', 'b', true)].sort(), ['b', 'c', 'd']);
  assert.deepEqual([...clickSelection(ids, new Set(['d']), 'a', 'gone', true)].sort(), ['a', 'd']);
});

test('a common Z beyond an image shows its last plane, and a MIP ignores Z', () => {
  assert.equal(overviewRequest(image('a'), { size: 256, mip: false, z: 40, t: 3 }).z, 4);
  assert.equal(overviewRequest(image('a'), { size: 256, mip: false, z: 40, t: 3 }).t, 0);
  const key = (z) => overviewKey(image('a'), overviewRequest(image('a'), { size: 256, mip: true, z, t: 0 }));
  assert.equal(key(1), key(3));
});

test('a turned or changed image never shows an earlier picture', () => {
  const request = overviewRequest(image('a'), { size: 256, mip: true, z: 0, t: 0 });
  const keys = [
    image('a'),
    image('a', { source_revision: 'r2' }),
    image('a', { orientation: { rotation: 90, flipH: false, flipV: false } }),
    image('a', { orientation: { rotation: 0, flipH: true, flipV: false } }),
  ].map((item) => overviewKey(item, request));
  assert.equal(new Set(keys).size, keys.length);
});

test('planes nobody waits for any more are not fetched', async () => {
  const item = image('scrub', { num_z: 30 });
  const asked = Array.from({ length: 10 }, (_, z) => ask(item, { z }));
  const dropped = asked.slice(0, 9).map(({ promise }) => promise.then(() => 'loaded', () => 'dropped'));
  asked.slice(0, 9).forEach(({ release }) => release());
  assert.equal(pending.length, 3, 'only three requests run at once');
  pending.forEach(({ answer }) => answer());
  await settled();
  assert.equal(pending.length, 4, 'the queue went straight to the plane still wanted');
  assert.match(pending[3].url, /z=9/);
  pending[3].answer();
  assert.equal((await asked[9].promise).planes[0][0], 7);
  assert.deepEqual((await Promise.all(dropped)).slice(3), Array(6).fill('dropped'));
});

test('two askers share one request; a closed image is asked for again', async () => {
  const item = image('shared');
  const first = ask(item);
  const second = ask(item);
  assert.equal(pending.length, 1);
  first.release();
  pending[0].answer(9);
  assert.equal((await second.promise).planes[0][0], 9);
  assert.equal((await ask(item).promise).maxima[0], 9);
  assert.equal(pending.length, 1, 'served from the store');

  clearOverviews('shared');
  const late = ask(item);
  assert.equal(pending.length, 2);
  // Closed while the picture was on its way: it must not be kept.
  clearOverviews('shared');
  pending[1].answer(5);
  await late.promise;
  ask(item);
  assert.equal(pending.length, 3);
  pending[2].answer();
});
