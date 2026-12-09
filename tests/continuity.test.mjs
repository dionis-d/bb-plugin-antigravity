import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRecall } from '../scripts/smoke-fork-recall.mjs';

for (const behavior of ['isolated', 'leak']) {
  test(`restarted BB bridge checks fork recall with ${behavior} ACP sessions`, async () => {
    let scratch;
    const cleaned = [];
    const run = checkRecall({
      launchSpec(root) {
        scratch = root;
        return { displayName: 'Synthetic ACP', command: process.execPath, env: {},
          args: [fileURLToPath(new URL('./continuity-acp.mjs', import.meta.url)), root, behavior] };
      },
      async clean(id) {
        await unlink(join(scratch, id));
        cleaned.push(id);
      },
      log() {},
    });
    if (behavior === 'leak') await assert.rejects(run, /source failed branch recall/);
    else await run;
    assert.equal(new Set(cleaned).size, 2);
    assert.equal(existsSync(scratch), false);
  });
}
