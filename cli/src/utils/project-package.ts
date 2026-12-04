import { readFileSync, statSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { unzipSync } from 'fflate';

/** Open a BIMDown directory or a root-relative ZIP without extracting it. */
export function openProjectText(path: string) {
  const archive = statSync(path).isDirectory() ? undefined : unzipSync(readFileSync(path));
  return (relative: string): string | undefined => {
    if (isAbsolute(relative) || relative.split('/').some(part =>
      !part || part === '.' || part === '..' || /[\\:\0]/.test(part))) {
      throw new Error(`Unsafe project path: ${relative}`);
    }
    if (archive) return Object.hasOwn(archive, relative) ? new TextDecoder().decode(archive[relative]) : undefined;
    try {
      return readFileSync(join(path, relative), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  };
}
