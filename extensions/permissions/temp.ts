// The system's temporary folder, allowed for one session when the user picks it. Models write
// scratch files there (a script to try, a log), and each command would ask again otherwise.
//
// The grant covers files inside the folder. Still asked: removing, moving or changing the
// permissions of what was there before the grant, of the folder itself or of a wildcard, and
// anything that a link in the folder leads to.

import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { relative, sep } from "node:path";
import { realPath, within } from "../shared/paths.ts";

export interface TempFolder {
  /** As the user knows it, e.g. "/tmp". */
  name: string;
  /** Where it really is, e.g. "/private/tmp". */
  real: string;
  /** What was in it when it was allowed: other programs' files, not this session's. */
  existing: ReadonlySet<string>;
}

function look(name: string): TempFolder | undefined {
  try {
    return { name, real: realPath(name), existing: new Set(readdirSync(name)) };
  } catch {
    return undefined;
  }
}

/** The temporary folders of this system, as they are now: /tmp, and the user's own one where it differs. */
export function tempFolders(names: readonly string[] = process.platform === "win32" ? [tmpdir()] : ["/tmp", tmpdir()]): TempFolder[] {
  const found: TempFolder[] = [];
  for (const name of names) {
    const folder = existsSync(name) ? look(name) : undefined;
    if (folder && !found.some((f) => f.real === folder.real)) found.push(folder);
  }
  return found;
}

/** Commands that take away what is at a path, or who may use it. */
const REMOVES = /^(rm|rmdir|unlink|mv|shred|truncate|chmod|chown|chgrp|chflags|srm|trash)$/;
const DELETE_OPTION = /^(--delete(-\w+)*|--remove-source-files)$/;

export function removes(names: readonly string[]): boolean {
  return names.some((name) => REMOVES.test(name) || DELETE_OPTION.test(name));
}

/** Whether an allowed temporary folder covers a path. `target` is where the path really leads. */
export function inTemp(target: string, temps: readonly TempFolder[], removing: boolean): boolean {
  return temps.some((temp) => {
    if (!within(temp.real, target)) return false;
    if (!removing) return true;
    const first = relative(temp.real, target).split(sep)[0] ?? "";
    return first !== "" && !/[*?[\]{}]/.test(first) && !temp.existing.has(first);
  });
}
