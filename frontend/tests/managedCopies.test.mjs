import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  mkdtemp, mkdir, readdir, realpath, rm, rename, symlink, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const { findCopies, trashCopies } = createRequire(import.meta.url)('../../desktop/managedCopies.js');

/** An uploads folder as earlier versions left it. */
async function uploads(t, files) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'copies-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of files) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), 'x'.repeat(10));
  }
  return root;
}
const names = (root, files) => files.map((file) => path.relative(root, file)).sort();
const left = async (root) => (await readdir(root, { recursive: true })).sort();

test('only raw microscope files are offered; what the user saved beside them stays', async (t) => {
  const root = await uploads(t, [
    'a.oir', 'B.OIR', 'big.oir', 'big_00001', 'c.nd2', '1a2b3c4d/a.oir',
    '1a2b3c4d/a_CH1.tif', '1a2b3c4d/a_merge.tif', 'dropped.tif', 'figure.pdf', 'notes_1', '.DS_Store',
  ]);
  const found = await findCopies(root, []);
  assert.deepEqual(names(root, found.copies),
    ['1a2b3c4d/a.oir', 'B.OIR', 'a.oir', 'big.oir', 'big_00001', 'c.nd2']);
  assert.equal(found.bytes, 60);
  assert.equal(found.others, 5);
});

test('a copy that is open is not offered, nor are its further parts', async (t) => {
  const root = await uploads(t, ['well.oir', 'well_00001', 'well_00002', 'well_2.oir', 'well-b_00001']);
  const found = await findCopies(root, [path.join(root, 'well.oir'), '/elsewhere/x.oir']);
  assert.deepEqual(names(root, found.copies), ['well-b_00001', 'well_2.oir']);
});

test('an open copy is recognised under another spelling of its folder', async (t) => {
  const root = await uploads(t, ['open.oir', 'old.oir']);
  const link = `${root}-link`;
  await symlink(root, link, 'junction');
  t.after(() => rm(link));
  for (const [folder, image] of [[link, path.join(root, 'open.oir')], [root, path.join(link, 'open.oir')]]) {
    assert.deepEqual(names(root, (await findCopies(folder, [image])).copies), ['old.oir']);
  }
  await trashCopies(link, [path.join(root, 'old.oir')], (file) => rm(file));
  await trashCopies(link, [path.join(root, 'open.oir')], (file) => rm(file));
  assert.deepEqual(await left(root), [], 'the folder itself stays');
});

test('nothing to do when no version ever stored a copy', async () => {
  assert.deepEqual(await findCopies('/no/such/folder', []), { copies: [], bytes: 0, others: 0 });
});

test('emptied folders go too, others stay, and one failure does not stop the rest', async (t) => {
  const root = await uploads(t, ['a.oir', 'one/a.oir', 'two/a.oir', 'two/a_merge.tif', 'three/a.oir']);
  const trash = await uploads(t, []);
  let count = 0;
  const failed = await trashCopies(root, (await findCopies(root, [])).copies, async (file) => {
    if (file.includes('three')) throw new Error('in use');
    count += 1;
    await rename(file, path.join(trash, String(count)));
  });
  assert.deepEqual(names(root, failed), ['three/a.oir']);
  assert.deepEqual(await left(root), ['three', 'three/a.oir', 'two', 'two/a_merge.tif']);
});
