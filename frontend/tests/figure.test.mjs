import assert from 'node:assert/strict';
import { test } from 'node:test';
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
  distinctParts, figureGrid, figureScalebarUm, sharedStart,
} = await import('../src/utils/figure.ts');
const { channelLabelsFor, useFigureStore } = await import('../src/stores/figureStore.ts');

const BLUE = [0, 0, 255];
const GREEN = [0, 255, 0];
const GRAY = [255, 255, 255];

const channel = (color, min, max, visible = true) => ({ visible, color, min, max });
const image = (id, look) => ({ id, label: `${id} label`, look });
const two = [
  image('a', [channel(BLUE, 1, 10), channel(GREEN, 2, 20), channel(GRAY, 3, 30, false)]),
  image('b', [channel(BLUE, 4, 40), channel(GREEN, 5, 50), channel(GRAY, 6, 60, false)]),
];
const panels = {
  arrangement: 'across', single: new Set([0, 1]), merge: true, gray: false, perRow: 4,
  bar: 'image', legend: false, channelLabels: ['DAPI', 'CD31', 'TD'], mergeLabel: 'Merge',
};
/** Which image and which channels each cell shows, in reading order. */
const contents = (grid) => grid.cells.map((cell) => (
  `${cell.image_id}:${cell.channels.map((c) => c.channel).join('+')}`));

test('channels across: one image per row, its own ranges, the bar on its last panel', () => {
  const grid = figureGrid(two, panels);
  assert.deepEqual(contents(grid), ['a:0', 'a:1', 'a:0+1', 'b:0', 'b:1', 'b:0+1']);
  assert.equal(grid.columns, 3);
  assert.deepEqual(grid.column_labels, ['DAPI', 'CD31', 'Merge']);
  assert.deepEqual(grid.row_labels, ['a label', 'b label']);
  assert.deepEqual(grid.cells[3].channels, [{ channel: 0, color: BLUE, min: 4, max: 40 }]);
  assert.deepEqual(grid.cells.map((cell) => cell.scalebar), [false, false, true, false, false, true]);
  assert.deepEqual(grid.legend, []);
});

test('channels down: the same pictures with rows and columns exchanged', () => {
  const grid = figureGrid(two, { ...panels, arrangement: 'down' });
  assert.deepEqual(contents(grid), ['a:0', 'b:0', 'a:1', 'b:1', 'a:0+1', 'b:0+1']);
  assert.equal(grid.columns, 2);
  assert.deepEqual(grid.column_labels, ['a label', 'b label']);
  assert.deepEqual(grid.row_labels, ['DAPI', 'CD31', 'Merge']);
  assert.deepEqual(grid.cells.map((cell) => cell.scalebar), [false, false, false, false, true, true]);
});

test('merged only: each picture carries its own name, whatever panels were chosen', () => {
  const three = [...two, image('c', two[0].look)];
  const grid = figureGrid(three, {
    ...panels, arrangement: 'merge', single: new Set(), merge: false, perRow: 2, legend: true,
  });
  assert.deepEqual(contents(grid), ['a:0+1', 'b:0+1', 'c:0+1']);
  assert.equal(grid.columns, 2);
  assert.deepEqual(grid.cells.map((cell) => cell.label), ['a label', 'b label', 'c label']);
  assert.ok(grid.cells.every((cell) => cell.scalebar));
  assert.deepEqual(grid.legend, [{ label: 'DAPI', color: BLUE }, { label: 'CD31', color: GREEN }]);
  // Fewer images than fit in a row leave no empty columns.
  assert.equal(figureGrid(two, { ...panels, arrangement: 'merge', perRow: 8 }).columns, 2);
});

test('gray is for single channels; the merge keeps its colors', () => {
  const grid = figureGrid(two.slice(0, 1), { ...panels, gray: true, bar: 'all' });
  assert.deepEqual(grid.cells[0].channels[0].color, GRAY);
  assert.deepEqual(grid.cells[2].channels.map((c) => c.color), [BLUE, GREEN]);
  assert.ok(grid.cells.every((cell) => cell.scalebar));
  assert.ok(figureGrid(two, { ...panels, bar: 'none' }).cells.every((cell) => !cell.scalebar));
});

test('a hidden channel can be shown on its own, and stays out of the merge', () => {
  const grid = figureGrid(two.slice(0, 1), { ...panels, single: new Set([2]) });
  assert.deepEqual(contents(grid), ['a:2', 'a:0+1']);
});

test('what cannot be drawn truthfully is refused in words', () => {
  const hidden = image('x', two[0].look.map((look) => ({ ...look, visible: false })));
  assert.match(figureGrid([], panels).problem, /画像がありません/);
  assert.match(figureGrid([two[0], hidden], panels).problem, /Mergeを作れません/);
  assert.match(figureGrid(two, { ...panels, single: new Set(), merge: false }).problem, /1つ以上/);
  // Without a merge, nothing depends on what is visible.
  assert.deepEqual(contents(figureGrid([hidden], { ...panels, merge: false })), ['x:0', 'x:1']);
});

test('one legend is refused when the images do not share its colors', () => {
  const recolored = image('c', [channel(GREEN, 1, 10), channel(BLUE, 2, 20), channel(GRAY, 3, 30, false)]);
  const fewer = image('d', [channel(BLUE, 1, 10), channel(GREEN, 2, 20, false), channel(GRAY, 3, 30, false)]);
  for (const other of [recolored, fewer]) {
    assert.match(figureGrid([two[0], other], { ...panels, legend: true }).problem, /凡例/);
    assert.ok('cells' in figureGrid([two[0], other], panels));
  }
  // Different ranges are not different colors.
  assert.equal(figureGrid(two, { ...panels, legend: true }).legend.length, 2);
});

test('image names are cut to what tells them apart, in whole words', () => {
  assert.deepEqual(
    distinctParts(['x_ctrl_day10_CD31', 'x_ctrl_day12_CD31', 'x_treated_day10_CD31']),
    ['ctrl_day10', 'ctrl_day12', 'treated_day10'],
  );
  assert.deepEqual(distinctParts(['s-1', 's-2']), ['1', '2']);
  assert.deepEqual(distinctParts(['only one']), ['only one']);
  assert.deepEqual(distinctParts([]), []);
  assert.deepEqual(distinctParts(['s_1', 's_1_2']), ['1', '1_2']);
  // Nothing would be left of the first, so both stay whole.
  assert.deepEqual(distinctParts(['s_', 's_1']), ['s_', 's_1']);
  // The same name in two folders has nothing to tell apart.
  assert.deepEqual(distinctParts(['s_1', 's_1']), ['s_1', 's_1']);
  assert.equal(sharedStart(['x_ctrl_day10', 'x_ctrl_day12']), 'x_ctrl');
  assert.equal(sharedStart(['alone_1']), 'alone_1');
  assert.equal(sharedStart(['a', 'b']), '');
  assert.equal(sharedStart([]), '');
});

test('the default bar fits the narrowest image, and needs every pixel size', () => {
  const size = (width, pixel_size_x) => ({ width, pixel_size_x });
  const um = figureScalebarUm([size(1024, 0.6), size(1024, 0.3)]);
  assert.ok(um > 0 && um <= 1024 * 0.3 * 0.25);
  assert.equal(figureScalebarUm([size(1024, 0.6), size(1024, 0)]), null);
  assert.equal(figureScalebarUm([]), null);
});

test('a stain name typed for one set of images is not used for another', () => {
  const { setChannelLabel } = useFigureStore.getState();
  setChannelLabel(0, 'DAPI', ['a', 'b']);
  setChannelLabel(1, 'CD31', ['b', 'c']);
  assert.deepEqual(channelLabelsFor(useFigureStore.getState(), ['c', 'd']), { 0: 'DAPI', 1: 'CD31' });
  assert.deepEqual(channelLabelsFor(useFigureStore.getState(), ['d', 'e']), {});
  setChannelLabel(1, 'Ki67', ['d']);
  assert.deepEqual(useFigureStore.getState().channelLabels, { 1: 'Ki67' });
});
