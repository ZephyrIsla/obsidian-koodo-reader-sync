// Keeps the checked-in python/ copies in sync with the canonical sources while developing.
//
// Layout on the author's machine:
//   <workspace>/koodo_bridge.py            (canonical engine, used by the CLI/bat)
//   <workspace>/obsidian-plugin/python/    (copies committed to GitHub so the repo is self-contained)
//
// When someone clones the repo on its own, the parent folder has no .py files, so this script
// does nothing and the checked-in python/ copies are used as-is.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const parent = path.resolve(root, '..');
const dstDir = path.join(root, 'python');

let copied = 0;
for (const name of ['koodo_bridge.py', 'koodo2ob.py']) {
  const src = path.join(parent, name);
  const dst = path.join(dstDir, name);
  if (!fs.existsSync(src)) continue; // cloned repo: keep the committed copy
  const a = fs.readFileSync(src);
  let b = null;
  try {
    b = fs.readFileSync(dst);
  } catch (e) {
    b = null;
  }
  if (!b || !a.equals(b)) {
    fs.mkdirSync(dstDir, { recursive: true });
    fs.writeFileSync(dst, a);
    copied++;
    console.log(`[sync-python] updated python/${name}`);
  }
}
if (!copied) console.log('[sync-python] python/ is up to date');
