import assert from 'node:assert/strict';
import test from 'node:test';

import { compositeBlocks, compositeInto } from '../src/utils/composite.ts';

/** The per-pixel form every view used before; the reference for exact equality. */
function reference(channels, count) {
  const pixels = new Uint8ClampedArray(count * 4);
  for (const ch of channels) {
    if (!ch.visible || !ch.data) continue;
    const [r, g, b] = ch.color;
    const range = ch.max - ch.min;
    const invRange = range > 0 ? 1 / range : 0;
    for (let i = 0; i < count; i++) {
      const norm = Math.min(1, Math.max(0, (ch.data[i] - ch.min) * invRange));
      const idx = i * 4;
      pixels[idx] = Math.min(255, pixels[idx] + norm * r);
      pixels[idx + 1] = Math.min(255, pixels[idx + 1] + norm * g);
      pixels[idx + 2] = Math.min(255, pixels[idx + 2] + norm * b);
      pixels[idx + 3] = 255;
    }
  }
  return pixels;
}

function composite(channels, count) {
  const pixels = new Uint8ClampedArray(count * 4);
  compositeInto(pixels, channels, count);
  return pixels;
}

/** Compared as bytes: listing the differences of large arrays takes minutes. */
function assertSamePixels(channels, what) {
  const [got, wanted] = [composite(channels, COUNT), reference(channels, COUNT)];
  assert.ok(Buffer.from(got.buffer).equals(Buffer.from(wanted.buffer)), what);
}

/** Deterministic noise over the whole uint16 range, ends included. */
function plane(count, seed, top = 65535) {
  const data = new Uint16Array(count);
  let state = seed;
  for (let i = 0; i < count; i++) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    data[i] = i === 0 ? 0 : i === 1 ? top : state % (top + 1);
  }
  return data;
}

const COUNT = 20000;

test('the merge is identical, bit for bit, to the per-pixel form', () => {
  const windows = [[0, 4095], [100, 1300], [37.5, 611.25], [0, 65535], [500, 501], [500.5, 502]];
  const colours = [
    [0, 255, 0], [255, 0, 0], [0, 100, 255], [180, 180, 180], [255, 105, 180], [255, 255, 255], [1, 0, 254],
  ];
  for (const [min, max] of windows) {
    const channels = colours.map((color, i) => ({
      visible: true, color, min, max, data: plane(COUNT, i + 1, i % 2 ? 4095 : 65535),
    }));
    for (let n = 1; n <= channels.length; n++) {
      assertSamePixels(channels.slice(0, n), `${min}-${max} x${n}`);
    }
  }
});

test('hidden, empty and flat-window channels behave as before', () => {
  const data = plane(COUNT, 9, 4095);
  const on = { visible: true, color: [0, 255, 0], min: 10, max: 900, data };
  for (const [i, channels] of [
    [],
    [{ ...on, visible: false }],
    [{ ...on, data: null }],
    [{ ...on, min: 900, max: 900 }],
    [{ ...on, min: 900, max: 10 }],
    [{ ...on, color: [0, 0, 0] }],
    [{ ...on, visible: false }, on, { ...on, data: null }],
  ].entries()) assertSamePixels(channels, `case ${i}`);
  // Nothing shown stays transparent, which the views paint over black.
  assert.equal(composite([], 4)[3], 0);
});

test('a small picture averages the merged image, not the raw values', () => {
  const [width, height] = [103, 77]; // no multiple of a block: the rest is left out
  const layer = (color, min, max, seed, top) => ({
    visible: true, color, min, max, data: plane(width * height, seed, top),
  });
  // Mostly beyond Max or below Min, where the order of the two steps matters.
  const channels = [
    layer([0, 0, 255], 3000, 5000, 1, 65535), layer([0, 255, 0], 100, 400, 2, 4095),
    layer([255, 255, 255], 3500, 4095, 3, 4095), layer([255, 105, 180], 0, 9000, 4, 4095),
  ];
  const whole = reference(channels, width * height);
  for (const block of [1, 2, 3, 7, 16]) {
    const small = compositeBlocks(channels, width, height, block);
    const quick = compositeBlocks(channels, width, height, block, true);
    assert.deepEqual([small.width, small.height], [Math.floor(width / block), Math.floor(height / block)]);
    for (let y = 0; y < small.height; y++) {
      for (let x = 0; x < small.width; x++) {
        for (let c = 0; c < 4; c++) {
          let sum = 0;
          for (let i = 0; i < block * block; i++) {
            sum += whole[4 * ((y * block + Math.floor(i / block)) * width + x * block + i % block) + c];
          }
          const at = 4 * (y * small.width + x) + c;
          assert.equal(small.pixels[at], Math.floor(sum / block ** 2 + 0.5), `block ${block} at ${x},${y},${c}`);
          assert.equal(quick.pixels[at], whole[4 * (y * block * width + x * block) + c], `quick ${block}`);
        }
      }
    }
  }
  const none = compositeBlocks([{ ...channels[0], visible: false }], width, height, 2);
  assert.ok(none.pixels.every((value) => value === 0), 'nothing shown stays transparent');
});

test('a block is never larger than the image', () => {
  const line = { visible: true, color: [10, 200, 30], min: 0, max: 1, data: new Uint16Array(64 * 3).fill(1) };
  const { pixels, width, height } = compositeBlocks([line], 64, 3, 16);
  assert.deepEqual([width, height], [21, 1]);
  assert.deepEqual([...pixels.subarray(0, 4)], [10, 200, 30, 255], 'no darker for rows that are not there');
});

test('the brightest block does not overflow its sum', () => {
  const white = { visible: true, color: [255, 255, 255], min: 0, max: 1, data: new Uint16Array(256).fill(9) };
  assert.deepEqual([...compositeBlocks([white], 16, 16, 16).pixels], [255, 255, 255, 255]);
});
