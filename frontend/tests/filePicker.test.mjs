import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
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

const { pickedFileInput } = await import('../src/utils/api.ts');

test('picker result normalization routes browser files, native paths, and cancel safely', () => {
  const browserFile = { name: 'image.tif' };
  assert.deepEqual(
    pickedFileInput({ paths: [], files: [browserFile], cancelled: false }),
    { kind: 'files', files: [browserFile] },
  );
  assert.deepEqual(
    pickedFileInput({ paths: ['/data/image.tif'], cancelled: false }),
    { kind: 'paths', paths: ['/data/image.tif'] },
  );
  assert.equal(pickedFileInput({ paths: [], cancelled: true }), null);
});

test('browser file picker uploads File objects while Electron keeps native paths', async () => {
  const [api, toolbar, app] = await Promise.all([
    readFile(new URL('../src/utils/api.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/Toolbar.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/App.tsx', import.meta.url), 'utf8'),
  ]);

  // The Electron bridge remains the first branch, so packaged native dialogs
  // are not replaced by an HTML input.
  assert.match(api, /if \(api\) return api\.chooseFiles\(\);/u);
  // Plain browsers must have a real, user-triggered file selection path; an
  // HTTP request to the backend's native-dialog endpoint can hang or be absent
  // in a static trial build.
  assert.match(api, /document\.createElement\('input'\)/u);
  assert.match(api, /input\.type = 'file'/u);
  assert.match(api, /input\.multiple = true/u);
  assert.match(api, /input\.click\(\)/u);
  assert.match(api, /files: File\[\]/u);
  assert.match(api, /typeof document !== 'undefined'\) return chooseBrowserFiles\(\)/u);
  // Both entry points take the one route tested below.
  assert.match(toolbar, /await openWithPicker\(\)/u);
  assert.match(app, /await openWithPicker\(\)/u);
});

test('chosen paths are opened, chosen File objects uploaded, and a silent picker is reported', async (t) => {
  const { openWithPicker } = await import('../src/hooks/openWithPicker.ts');
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(decodeURIComponent(String(url)).split('&')[0]);
    return Response.json({ error: 'refused' }, { status: 400 });
  });
  const pick = async (answer) => {
    requests.length = 0;
    globalThis.window = { electronAPI: { chooseFiles: async () => answer } };
    return openWithPicker();
  };
  t.after(() => { delete globalThis.window; });

  const native = await pick({ paths: ['/data/a.oir'], cancelled: false });
  assert.match(requests[0], /^\/api\/open\?path=\/data\/a\.oir$/u);
  assert.match(native.problem, /a\.oir/u);

  await pick({ paths: [], files: [new File(['x'], 'b.tif')], cancelled: false });
  assert.equal(requests[0], '/api/upload');
  assert.ok(!requests.some((url) => url.startsWith('/api/open')), 'a browser gives no path to open');

  assert.deepEqual(await pick({ paths: [], cancelled: true }), { opened: false, problem: null });
  assert.deepEqual(requests, []);
  assert.match((await pick({ paths: [], cancelled: false })).problem, /選択されませんでした/u);
});
