/**
 * Raw channel planes → the coloured image on screen.
 *
 * One definition for 2D, Split, Compare and the gallery. They each had their own
 * copy of this loop, so a change to one could make the same window look
 * different in another view.
 */

export interface CompositeChannel {
  visible: boolean;
  color: readonly [number, number, number];
  min: number;
  max: number;
  data: Uint16Array | null;
}

const RAW_LEVELS = 65536;
const OPAQUE = 0xff000000 | 0;
/** Set in the alpha byte of a table entry that lies between two levels. */
const HALFWAY = 1 << 24;

// Views that show many images use the same few windows for all of them.
const MAX_TABLES = 24;
const tables = new Map<string, Int32Array>();

/**
 * What a window and a colour make of every raw value: RGB as the lower three
 * bytes of a 32-bit pixel (every platform here is little-endian).
 */
function pixelTable({ min, max, color }: CompositeChannel): Int32Array {
  const key = `${min}|${max}|${color}`;
  const known = tables.get(key);
  if (known) return known;
  const table = new Int32Array(RAW_LEVELS);
  const bytes = new Uint8ClampedArray(table.buffer); // rounds as the canvas does
  if (max > min) {
    const inverse = 1 / (max - min);
    const first = Math.min(RAW_LEVELS, Math.max(0, Math.ceil(min)));
    const full = Math.min(RAW_LEVELS, Math.max(first, Math.floor(max) + 1));
    for (let value = first; value < full; value++) {
      const level = Math.min(1, (value - min) * inverse);
      for (let component = 0; component < 3; component++) {
        const added = level * color[component];
        bytes[4 * value + component] = added;
        if (Math.abs((added % 1) - 0.5) < 1e-6) table[value] |= HALFWAY;
      }
    }
    table.fill(color[0] | (color[1] << 8) | (color[2] << 16), full);
  }
  if (tables.size >= MAX_TABLES) tables.delete(tables.keys().next().value!);
  tables.set(key, table);
  return table;
}

interface Layer {
  channel: CompositeChannel;
  table: Int32Array;
  /** Whether a layer before it has put in some of its colours. */
  overlaps: boolean;
}

function layersOf(channels: readonly CompositeChannel[]): Layer[] {
  let written = 0;
  return channels.filter(({ visible, data }) => visible && data).map((channel) => {
    const uses = channel.color.reduce((bits, component, c) => bits | (component > 0 ? 1 << c : 0), 0);
    const overlaps = (uses & written) !== 0;
    written |= uses;
    return { channel, table: pixelTable(channel), overlaps };
  });
}

/** Merge into `target` every `step`th pixel of the image, starting at `from`. */
function merge(layers: readonly Layer[], from: number, step: number, target: Int32Array): void {
  const count = target.length;
  target.fill(layers.length > 0 ? OPAQUE : 0);
  for (const { channel, table, overlaps } of layers) {
    const raw = channel.data!;
    if (overlaps) add(channel, table, from, step, target);
    else for (let i = 0, p = from; i < count; i++, p += step) target[i] |= table[raw[p]];
  }
}

function add(
  { min, max, color, data }: CompositeChannel, table: Int32Array,
  from: number, step: number, target: Int32Array,
): void {
  const raw = data!;
  const count = target.length;
  const bytes = new Uint8ClampedArray(target.buffer, target.byteOffset, 4 * count);
  const inverse = max > min ? 1 / (max - min) : 0;
  for (let i = 0, p = from; i < count; i++, p += step) {
    const more = table[raw[p]];
    if ((more & HALFWAY) !== 0) {
      // Halfway between two levels, the sum is rounded to the even one. Which
      // one that is depends on what is there, so this value cannot be rounded
      // before it is added.
      const level = Math.min(1, Math.max(0, (raw[p] - min) * inverse));
      bytes[4 * i] += level * color[0];
      bytes[4 * i + 1] += level * color[1];
      bytes[4 * i + 2] += level * color[2];
      continue;
    }
    // Three additions in two sums. A component past 255 carries into the byte
    // above it, and the carry then fills the component with ones.
    const now = target[i];
    let redBlue = (now & 0xff00ff) + (more & 0xff00ff);
    let green = (now & 0xff00) + (more & 0xff00);
    const over = redBlue & 0x1000100;
    redBlue |= over - (over >>> 8);
    const overGreen = green & 0x10000;
    green |= overGreen - (overGreen >>> 8);
    target[i] = OPAQUE | (redBlue & 0xff00ff) | (green & 0xff00);
  }
}

/**
 * Merge every visible channel into RGBA `pixels`.
 *
 * Whole pixels are looked up and joined as 32-bit numbers, several times faster
 * than a multiplication, two clamps and a rounding for each of their colours.
 * The result is the same to the last bit.
 */
export function compositeInto(
  pixels: Uint8ClampedArray,
  channels: readonly CompositeChannel[],
  count: number,
): void {
  merge(layersOf(channels), 0, 1, new Int32Array(pixels.buffer, pixels.byteOffset, count));
}

export interface Picture {
  pixels: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
}

/**
 * The merged image with each block of `wantedBlock` x `wantedBlock` pixels averaged
 * into one, or with `quick` only the first pixel of each block.
 *
 * What is averaged is the merged image, as when the large one is seen from afar.
 * Averaging the raw values and applying Min and Max to that gives another
 * brightness: spots beyond Max spread, and noise around Min disappears.
 */
export function compositeBlocks(
  channels: readonly CompositeChannel[],
  imageWidth: number,
  imageHeight: number,
  wantedBlock: number,
  quick = false,
): Picture {
  const block = Math.max(1, Math.min(wantedBlock, imageWidth, imageHeight));
  const width = Math.floor(imageWidth / block);
  const height = Math.floor(imageHeight / block);
  const target = new Int32Array(width * height);
  const layers = layersOf(channels);
  if (block === 1 || quick) {
    for (let y = 0; y < height; y++) {
      merge(layers, y * block * imageWidth, block, target.subarray(y * width, (y + 1) * width));
    }
  } else {
    const row = new Int32Array(width * block);
    // Two colours share a sum: 16 bits each hold 256 pixels of 255.
    const redBlue = new Int32Array(width);
    const green = new Int32Array(width);
    const area = block * block;
    const half = area >> 1;
    for (let y = 0, out = 0; y < height; y++) {
      redBlue.fill(0);
      green.fill(0);
      for (let line = 0; line < block; line++) {
        merge(layers, (y * block + line) * imageWidth, 1, row);
        for (let x = 0, i = 0; x < width; x++) {
          for (const end = i + block; i < end; i++) {
            redBlue[x] += row[i] & 0xff00ff;
            green[x] += (row[i] >>> 8) & 0xff;
          }
        }
      }
      for (let x = 0; x < width; x++, out++) {
        const blue = ((redBlue[x] >>> 16) + half) / area;
        const red = ((redBlue[x] & 0xffff) + half) / area;
        if (layers.length > 0) {
          target[out] = OPAQUE | (blue << 16) | (((green[x] + half) / area) << 8) | red;
        }
      }
    }
  }
  return { pixels: new Uint8ClampedArray(target.buffer), width, height };
}

/** The same image on an offscreen canvas, ready to blit at any zoom. */
export function compositeCanvas(
  channels: readonly CompositeChannel[],
  width: number,
  height: number,
): OffscreenCanvas | null {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  if (!context) return null;
  const image = context.createImageData(width, height);
  compositeInto(image.data, channels, width * height);
  context.putImageData(image, 0, 0);
  return canvas;
}
