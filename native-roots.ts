import { lstat, readdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import { experimental_filterResolvedNativeRoots, type ExperimentalNativeRootsResolveAnswer } from "@get-bb/plugin-sdk/host";

const configSchema = z.object({
  plugins: z.record(z.string(), z.object({ enabled: z.boolean().optional() })).optional(),
});
const manifestSchema = z.object({ disabled: z.boolean().optional() });
const manifests = ["plugin.json", ".antigravity-plugin/plugin.json", ".gemini-plugin/plugin.json"];

async function readJson<T>(path: string, schema: z.ZodType<T>): Promise<T | undefined> {
  try {
    const parsed = schema.safeParse(JSON.parse(await readFile(path, "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

async function projectDirectories(cwd: string | null): Promise<string[]> {
  if (!cwd || !isAbsolute(cwd)) return [];
  const directories = [];
  for (let path = cwd; ; path = dirname(path)) {
    directories.push(path);
    if (await lstat(join(path, ".git")).then(() => true, () => false)) return directories.reverse();
    if (path === dirname(path)) return [cwd];
  }
}

export async function resolvePluginSkills(home: string, cwd: string | null) {
  const config = await readJson(join(home, ".gemini/config/config.json"), configSchema);
  const skills: NonNullable<ExperimentalNativeRootsResolveAnswer["skills"]> = [];

  async function collect(pluginsDir: string, origin: "project" | "user") {
    const entries = await readdir(pluginsDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const plugin = join(pluginsDir, entry.name);
      for (const file of manifests) {
        const manifest = await readJson(join(plugin, file), manifestSchema);
        if (!manifest) continue;
        if (config?.plugins?.[entry.name]?.enabled ?? !manifest.disabled) {
          skills.push({ path: join(plugin, "skills"), origin });
        }
        break;
      }
    }
  }

  for (const directory of await projectDirectories(cwd)) {
    await collect(join(directory, ".agents/plugins"), "project");
    await collect(join(directory, ".agent/plugins"), "project");
  }
  await collect(join(home, ".gemini/config/plugins"), "user");
  await collect(join(home, ".gemini/plugins"), "user");
  return experimental_filterResolvedNativeRoots({ skills }, { warn: console.warn }).answer;
}
