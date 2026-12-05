import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolvePluginSkills } from '../native-roots.ts';

test('discovers enabled plugin skill roots on the workspace host', async t => {
  const base = await mkdtemp(join(tmpdir(), 'agy-skills-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const repo = join(base, 'project');
  const cwd = join(repo, 'nested');
  async function file(path, contents = '{}') {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents);
  }
  await file(join(repo, '.git'), 'gitdir: example');
  await file(join(base, '.agents/plugins/outside/plugin.json'));
  await file(join(repo, '.agents/plugins/project/.antigravity-plugin/plugin.json'));
  await file(join(cwd, '.agent/plugins/nested/.gemini-plugin/plugin.json'));
  await file(join(home, '.gemini/config/plugins/off/plugin.json'));
  await file(join(home, '.gemini/plugins/on/plugin.json'), '{"disabled":true}');
  await file(join(home, '.gemini/plugins/invalid/plugin.json'), 'incomplete');
  await file(join(home, '.gemini/config/config.json'), '{"plugins":{"off":{"enabled":false},"on":{"enabled":true}}}');
  const skills = async cwd => (await resolvePluginSkills(home, cwd)).skills.map(root => [root.path, root.origin]);
  const personal = [join(home, '.gemini/plugins/on/skills'), 'user'];
  assert.deepEqual(await skills(cwd), [
    [join(repo, '.agents/plugins/project/skills'), 'project'],
    [join(cwd, '.agent/plugins/nested/skills'), 'project'],
    personal,
  ]);
  assert.deepEqual(await skills(null), [personal]);
  assert.deepEqual(await skills(home), [personal]);
});
