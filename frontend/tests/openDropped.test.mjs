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

const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;
const { useImageStore } = await import('../src/stores/imageStore.ts');
const { useViewStore } = await import('../src/stores/viewStore.ts');
const { useOperationStore } = await import('../src/stores/operationStore.ts');
const { usePlateStore } = await import('../src/stores/plateStore.ts');
const { LARGE_DROP_COUNT, openDropped } = await import('../src/hooks/openDropped.ts');
const { canOpenInPlace, locateDroppedFiles } = await import('../src/utils/api.ts');
const { defaultOutputDir } = await import('../src/utils/paths.ts');

/** A stand-in for the desktop shell, which alone can say where a file is. */
function desktopShell(paths) {
  globalThis.window = {
    electronAPI: { pathForFile: (file) => paths[file.name] ?? '' },
    setTimeout: globalThis.setTimeout.bind(globalThis),
  };
}

/** Answer the backend's routes and remember which were asked for. */
function backend(resolved) {
  const asked = [];
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    asked.push(path.split('?')[0]);
    const json = (body) => new Response(JSON.stringify(body), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
    if (path === '/api/drop/resolve') {
      asked.push(JSON.parse(init.body));
      return json(resolved);
    }
    if (path === '/api/images') return json([]);
    // Opening itself is covered elsewhere; a refusal is enough to see it tried.
    if (path.startsWith('/api/open') || path.startsWith('/api/upload')) {
      return new Response(JSON.stringify({ detail: '開けません' }), {
        status: 422, headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`unexpected request: ${path}`);
  };
  return asked;
}

beforeEach(() => {
  useImageStore.setState(useImageStore.getInitialState(), true);
  useViewStore.setState(useViewStore.getInitialState(), true);
  useOperationStore.setState(useOperationStore.getInitialState(), true);
  usePlateStore.setState(usePlateStore.getInitialState(), true);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
});

const never = async () => { throw new Error('must not ask'); };

test('the desktop shell gives paths; a file it cannot place is uploaded instead', () => {
  desktopShell({ 'a.oir': '/data/a.oir', 'b.oir': '/data/b.oir' });
  assert.equal(canOpenInPlace(), true);
  const fromWebPage = { name: 'from-a-page.tif' };
  const located = locateDroppedFiles([{ name: 'a.oir' }, fromWebPage, { name: 'b.oir' }]);
  assert.deepEqual(located.paths, ['/data/a.oir', '/data/b.oir']);
  assert.deepEqual(located.uploads, [fromWebPage]);
});

test('a plain browser has no paths, so everything is uploaded', () => {
  globalThis.window = {};
  assert.equal(canOpenInPlace(), false);
  const file = { name: 'a.oir' };
  assert.deepEqual(locateDroppedFiles([file]), { paths: [], uploads: [file] });
});

test('a dropped original is opened where it is and never copied', async () => {
  desktopShell({ 'a.oir': '/data/a.oir', 'notes.txt': '/data/notes.txt' });
  const asked = backend({
    files: ['/data/a.oir'],
    plates: [],
    skipped: [{ name: 'notes.txt', reason: '対応していない形式です' }],
  });
  await openDropped([{ name: 'a.oir' }, { name: 'notes.txt' }], never);

  assert.deepEqual(asked[1], { paths: ['/data/a.oir', '/data/notes.txt'] });
  assert.equal(asked.includes('/api/open'), true);
  assert.equal(asked.includes('/api/upload'), false);
  // Both the file that failed and the one that was left out are named.
  const message = useImageStore.getState().loadError;
  assert.match(message, /a\.oir: .*開けません/);
  assert.match(message, /notes\.txt: 対応していない形式です/);
});

test('an acquisition folder waits for the plate dialog; a second one is not dropped silently', async () => {
  desktopShell({ plate1: '/data/plate1', plate2: '/data/plate2' });
  const asked = backend({ files: [], plates: ['/data/plate1', '/data/plate2'], skipped: [] });
  await openDropped([{ name: 'plate1' }, { name: 'plate2' }], never);

  assert.equal(asked.includes('/api/open'), false);
  assert.match(useImageStore.getState().loadError, /1つずつ/);
  const store = usePlateStore.getState();
  assert.equal(store.takeRequestedFolder(), '/data/plate1');
  // Consumed once: reopening the dialog later must not reload it.
  assert.equal(usePlateStore.getState().takeRequestedFolder(), null);

  // A drop with nothing to report takes the message of the last one away.
  backend({ files: [], plates: ['/data/plate1'], skipped: [] });
  await openDropped([{ name: 'plate1' }], never);
  assert.equal(useImageStore.getState().loadError, null);
});

test('a very large drop asks first and opens nothing when declined', async () => {
  desktopShell({ folder: '/data/folder' });
  const files = Array.from({ length: LARGE_DROP_COUNT + 1 }, (_, i) => `/data/folder/${i}.oir`);
  const asked = backend({ files, plates: [], skipped: [] });
  const counts = [];
  await openDropped([{ name: 'folder' }], async (count) => { counts.push(count); return false; });
  assert.deepEqual(counts, [LARGE_DROP_COUNT + 1]);
  assert.equal(asked.includes('/api/open'), false);
});

test('a save starts beside the original, but never in a folder the app keeps for itself', () => {
  assert.equal(defaultOutputDir({ source_path: '/data/exp/a.oir' }), '/data/exp');
  assert.equal(defaultOutputDir({ source_path: 'E:\\exp\\a.oir' }), 'E:\\exp');
  // The app's own copy: hidden from the user, so not a place to leave figures.
  assert.equal(
    defaultOutputDir({ source_path: '/home/u/.app/uploads/x/a.oir', managed_copy: true }),
    '',
  );
  assert.equal(defaultOutputDir({ source_path: '/private/var/folders/x/a.oir' }), '');
  assert.equal(defaultOutputDir({ source_path: '/tmp/a.oir' }), '');
  // Only those roots. A folder that merely starts with the same letters is fine.
  assert.equal(defaultOutputDir({ source_path: '/tmpdata/a.oir' }), '/tmpdata');
  assert.equal(defaultOutputDir(null), '');
});
