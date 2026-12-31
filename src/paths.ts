import { homedir } from "node:os";
import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * A path from a setting, with a leading `~` as the home folder. Only a shell expands
 * `~`, and the JSON config has no shell. Without this, each project would get its own
 * folder named "~", with its own empty database in it.
 */
export function expandHome(path: string): string {
  return /^~(?=$|[\\/])/.test(path) ? join(homedir(), path.slice(1)) : path;
}

/**
 * Versions before `expandHome` put the file of "~/notes.db" into a folder with the name "~"
 * in the project. Returns a text that says where it is, if there is one, because those notes
 * would seem to be lost. The file is not opened or changed.
 */
export function findOldDatabase(setting: string | undefined, dbPath: string): string | undefined {
  if (!setting || expandHome(setting) === setting) return undefined;
  const old = resolve(setting);
  // The second check is for a link named "~" to the home folder.
  if (!existsSync(old) || (existsSync(dbPath) && realpathSync(old) === realpathSync(dbPath))) return undefined;
  return (
    `An older version left a database in ${old}. Its notes are not in the results, because this version uses ${dbPath}. ` +
    `To move them, run \`export\` with RECALL_DB_PATH set to the old file, then \`import\` (see "Upgrade" in the README). ` +
    `This message ends when the old file is renamed.`
  );
}
