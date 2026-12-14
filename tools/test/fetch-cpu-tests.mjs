// Downloads the SingleStepTests 68000 suite STEmu's CPU is checked against into
// tools/test/downloads/ (not part of the project: about 200 MB). GPL v2 or later, see LICENSE.
//
//   node tools/test/fetch-cpu-tests.mjs
//
// Files already there are kept. The suite is by Thomas Harte, under the MIT licence:
// https://github.com/SingleStepTests/680x0

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = 'SingleStepTests/680x0';
const DIR = '68000/v1';

const here = path.dirname(fileURLToPath(import.meta.url));

async function get(url) {
  for (let tries = 0; ; tries++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'stemu-tests' } });
      if (!res.ok) throw new Error(`${res.status} ${url}`);
      return new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      if (tries === 3) throw e;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

const out = path.join(here, 'downloads', '680x0');
fs.mkdirSync(path.join(out, DIR), { recursive: true });
const tree = JSON.parse(new TextDecoder().decode(await get(`https://api.github.com/repos/${REPO}/git/trees/main?recursive=1`)));
const files = tree.tree.filter((t) => t.type === 'blob' && (t.path.startsWith(DIR + '/') || /^(LICENSE|README\.md)$/.test(t.path)));
let done = 0, got = 0;
const queue = files.slice();
async function worker() {
  for (let f; (f = queue.shift());) {
    const to = path.join(out, f.path);
    if (!fs.existsSync(to) || fs.statSync(to).size !== f.size) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, await get(`https://raw.githubusercontent.com/${REPO}/main/${f.path}`));
      got++;
    }
    if (++done % 20 === 0) console.log(`${done} / ${files.length}`);
  }
}
await Promise.all([worker(), worker(), worker(), worker()]);
console.log(`${files.length} files in ${path.relative(process.cwd(), out)} (${got} downloaded)`);
