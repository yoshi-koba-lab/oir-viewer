import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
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
  defaultSaveScalebarUm, hexToRgb, saveScalebarPreview, saveScalebarVisualScale,
} = await import('../src/utils/saveScalebar.ts');
const { formatUm, niceScaleLength } = await import('../src/utils/scalebar.ts');

test('the default length is a round value near 20% of the output width', () => {
  // 2909 px at 0.62 µm/px: 20% is 360 µm, rounded down to 200 µm (322 px, 11%).
  assert.equal(defaultSaveScalebarUm(0.62, 2909), 200);
  // 1024 px at 0.124 µm/px: 20% is 25.4 µm → 20 µm.
  assert.equal(defaultSaveScalebarUm(0.124, 1024), 20);
  const um = defaultSaveScalebarUm(0.5, 200);
  assert.ok(um > 0 && um / 0.5 <= 200 * 0.55, `bar ${um} µm exceeds 55% of a 200 px image`);
  assert.equal(defaultSaveScalebarUm(0, 1024), null);
  assert.equal(defaultSaveScalebarUm(0.5, 0), null);
});

test('strokes scale with output width, clamped, times the user size', () => {
  assert.equal(saveScalebarVisualScale(600, 100), 1);
  assert.equal(saveScalebarVisualScale(200, 100), 0.75);
  assert.equal(saveScalebarVisualScale(6000, 100), 4);
  assert.equal(saveScalebarVisualScale(600, 200), 2);
});

test('the preview reports the pixel length and refuses what the backend refuses', () => {
  const ok = saveScalebarPreview(20, 0.5, 200, 120, 100);
  assert.equal(ok.barPx, 40);
  assert.equal(ok.problem, '');
  assert.ok(Math.abs(ok.fraction - 0.2) < 1e-9);
  assert.match(saveScalebarPreview(200, 0.5, 200, 120, 100).problem, /収まりません/);
  assert.match(saveScalebarPreview(20, 0, 200, 120, 100).problem, /画素サイズ/);
  assert.match(saveScalebarPreview(0, 0.5, 200, 120, 100).problem, /0 より大きい/);
  assert.match(saveScalebarPreview(20, 0.5, 200, 120, 10).problem, /25〜400%/);
  assert.match(saveScalebarPreview(20, 0.5, 600, 30, 400).problem, /高さ/);
});

test('colours parse to RGB and fall back to white', () => {
  assert.deepEqual(hexToRgb('#ff00a0'), [255, 0, 160]);
  assert.deepEqual(hexToRgb('00ff00'), [0, 255, 0]);
  assert.deepEqual(hexToRgb('red'), [255, 255, 255]);
});

test('a scale bar never states a length other than its own', () => {
  // The same list as in the backend's self-test: both sides write these labels.
  for (const [um, label] of [
    [100, '100 µm'], [12.5, '12.5 µm'], [1.25, '1.25 µm'], [1000, '1 mm'], [1049, '1.049 mm'],
    [1250, '1.25 mm'], [0.5, '500 nm'], [0.0625, '62.5 nm'],
  ]) assert.equal(formatUm(um), label);
  // What the automatic length chooses, computed in floating point.
  assert.deepEqual([0.02, 0.05, 0.2, 2, 50, 200, 5000].map((um) => formatUm(niceScaleLength(um * 1.001))),
    ['20 nm', '50 nm', '200 nm', '2 µm', '50 µm', '200 µm', '5 mm']);
});
