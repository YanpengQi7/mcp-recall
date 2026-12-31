import { homedir } from "node:os";
import { join } from "node:path";

/**
 * A path from a setting, with a leading `~` as the home folder. Only a shell expands
 * `~`, and the JSON config has no shell. Without this, each project would get its own
 * folder named "~", with its own empty database in it.
 */
export function expandHome(path: string): string {
  return /^~(?=$|[\\/])/.test(path) ? join(homedir(), path.slice(1)) : path;
}
