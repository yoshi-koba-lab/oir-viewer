'use strict';
/**
 * Copies of dropped images that earlier versions made.
 *
 * They stored every dropped file again under ~/.oir-viewer/uploads and opened
 * that. Drops are opened in place now, so the copies only take up space. But a
 * picture saved "next to the original" went to the same folders, and the viewer
 * writes no raw microscope format: only those are ever offered for removal.
 */
const fs = require('node:fs/promises');
const path = require('node:path');

const RAW_FORMATS = new Set(['.oir', '.oib', '.oif', '.nd2', '.lif', '.czi']);
/** The further parts of a split .oir are called `<name>_00001`, with no extension. */
const SPLIT_PART = /_\d{5}$/;

const isRaw = (name) => (
  RAW_FORMATS.has(path.extname(name).toLowerCase()) || SPLIT_PART.test(name)
);

/** One spelling per file: a link or another letter case names the same one. */
const realPath = (file) => fs.realpath(file).catch(() => path.resolve(file));

/** Whether `file` is one of the open images, or a further part of one. */
function belongsToOpenImage(file, openImages) {
  return openImages.some((open) => {
    const stem = open.slice(0, -path.extname(open).length || undefined);
    return file === open
      || (file.startsWith(`${stem}_`) && SPLIT_PART.test(file.slice(stem.length)));
  });
}

/** The copies nothing uses, their size, and how many other files lie with them. */
async function findCopies(root, openImages) {
  const found = { copies: [], bytes: 0, others: 0 };
  const inUse = await Promise.all(openImages.map(realPath));
  let entries;
  try {
    entries = await fs.readdir(await realPath(root), { recursive: true, withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return found;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isFile() || entry.name === '.DS_Store') continue;
    const file = path.join(entry.parentPath, entry.name);
    if (isRaw(entry.name) && !belongsToOpenImage(file, inUse)) {
      found.copies.push(file);
      found.bytes += (await fs.stat(file)).size;
    } else {
      found.others += 1;
    }
  }
  return found;
}

/**
 * Hand each copy to `trash`, then drop the folders this left empty. Returns the
 * files that could not be moved; one failure does not stop the rest.
 */
async function trashCopies(root, copies, trash) {
  const failed = [];
  const top = await realPath(root);
  for (const file of copies) {
    try {
      await trash(file);
      const folder = path.dirname(file);
      // Refused by the system unless the folder is empty.
      if (folder !== top) await fs.rmdir(folder).catch(() => {});
    } catch {
      failed.push(file);
    }
  }
  return failed;
}

module.exports = { findCopies, trashCopies };
