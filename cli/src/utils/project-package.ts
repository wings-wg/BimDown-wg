import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join, isAbsolute, relative, sep } from 'node:path';
import { unzipSync } from 'fflate';

/** Open a BIMDown directory or a root-relative ZIP without extracting it. */
export function openProjectFiles(path: string) {
  const archive = statSync(path).isDirectory() ? undefined : unzipSync(readFileSync(path));
  function localPath(name: string) {
    if (isAbsolute(name) || name.split('/').some(part =>
      !part || part === '.' || part === '..' || /[\\:\0]/.test(part))) {
      throw new Error(`Unsafe project path: ${name}`);
    }
    return join(path, name);
  }
  function readText(name: string) {
    const file = localPath(name);
    if (archive) return Object.hasOwn(archive, name) ? new TextDecoder().decode(archive[name]) : undefined;
    try {
      return readFileSync(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }
  function readAttachment(name: string, expectedSize: number) {
    const file = localPath(name);
    if (archive) return Object.hasOwn(archive, name) ? archive[name] : undefined;
    try {
      const actual = realpathSync(file);
      const scoped = relative(realpathSync(path), actual);
      if (!scoped || scoped === '..' || scoped.startsWith('..' + sep) || isAbsolute(scoped)) return undefined;
      const stat = statSync(actual);
      if (!stat.isFile()) return undefined;
      return stat.size === expectedSize ? readFileSync(actual) : new Uint8Array();
    } catch {
      return undefined;
    }
  }
  return { readText, readAttachment };
}

export function openProjectText(path: string) {
  return openProjectFiles(path).readText;
}
