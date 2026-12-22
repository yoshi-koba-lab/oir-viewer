import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fragmentShader } from '../src/utils/volumeShader.ts';

/**
 * Run lines of the shader itself as JavaScript. The ones used here hold numbers,
 * or treat each component of a vector alike, so only the names have to change.
 */
function run(from, to, inputs, results) {
  const start = fragmentShader.indexOf(from);
  const end = fragmentShader.indexOf(';', fragmentShader.indexOf(to)) + 1;
  assert.ok(start >= 0 && end > start, `the shader has no "${from}" … "${to}" any more`);
  const body = fragmentShader.slice(start, end)
    .replace(/\bfloat\(/g, 'Number(')
    .replace(/\b(?:float|vec3) (\w+) =/g, 'let $1 =')
    .replace(/\b(min|max|abs|ceil|floor|sign)\(/g, 'Math.$1(');
  return new Function(...Object.keys(inputs), `${body} return { ${results} };`)(...Object.values(inputs));
}

/** Where along Z the shader reads a stack, on a ray through the middle of the slab. */
function sampledZ(planes, [zMin, zMax], degrees, steps, down = 1) {
  const angle = degrees * Math.PI / 180;
  const rayDir = { x: Math.sin(angle), y: 0, z: -down * Math.cos(angle) };
  const middle = { x: 0.5, z: (zMin + zMax) / 2 };
  const vOrigin = { x: middle.x - 2 * rayDir.x, z: middle.z - 2 * rayDir.z };
  const half = Math.min(0.5 / Math.abs(rayDir.x || 1e-9), (zMax - zMin) / 2 / Math.abs(rayDir.z));
  const bounds = { x: 2 - half, y: 2 + half };
  const size = { x: 1024, y: 1024, z: planes };
  const speed = { x: rayDir.x * size.x, y: 0, z: rayDir.z * size.z };
  const { start, stepSize } = run('float zSpeed', 'if (start > bounds.y)', {
    rayDir, vOrigin, bounds, size, speed, uSteps: steps,
  }, 'start, stepSize');
  const read = [];
  for (let i = 0; i < 1024 && start + i * stepSize <= bounds.y; i++) {
    read.push(vOrigin.z + rayDir.z * (start + i * stepSize));
  }
  const reached = [bounds.x, bounds.y].map((t) => vOrigin.z + rayDir.z * t).sort((a, b) => a - b);
  return { read, reached };
}

test('a ray reads every plane it passes at its centre, however few or many there are', () => {
  for (const planes of [1, 2, 5, 23, 50, 201, 700]) {
    for (const slab of [[0, 1], [0.2, 0.6]]) {
      for (const degrees of [0, 30, 60]) {
        for (const steps of [200, 64]) {
          for (const down of [1, -1]) {
            const { read, reached } = sampledZ(planes, slab, degrees, steps, down);
            const what = `${planes} planes, ${slab}, ${degrees} degrees, ${steps} steps`;
            assert.ok(read.length >= 1 && read.length <= Math.max(steps, planes) + 1, `${what}: ${read.length} samples`);
            for (let plane = 0; plane < planes; plane++) {
              const centre = (plane + 0.5) / planes;
              if (centre < reached[0] + 1e-9 || centre > reached[1] - 1e-9) continue;
              const nearest = Math.min(...read.map((z) => Math.abs(z - centre))) * planes;
              assert.ok(nearest < 1e-6, `${what}: plane ${plane + 1} is missed by ${nearest} of a plane`);
            }
          }
        }
      }
    }
  }
});

test('voxels outside the selected planes or the crop never blend into the picture', () => {
  const readable = (low, high, size) => run('vec3 middle', 'vec3 last', { low, high, size }, 'first, last');
  // One plane of seven: only its centre is read, so nothing of its neighbours.
  assert.deepEqual(readable(3 / 7, 4 / 7, 7), { first: 3.5 / 7, last: 3.5 / 7 });
  // Columns 2 to 5 of eight: from the centre of the first to that of the last.
  assert.deepEqual(readable(2 / 8, 6 / 8, 8), { first: 2.5 / 8, last: 5.5 / 8 });
});
