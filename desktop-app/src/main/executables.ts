import * as fs from 'fs';
import * as path from 'path';

export interface Executable {
  file: string;
  prefixArgs: string[];
  env: Record<string, string>;
}

function pathDirs(env: NodeJS.ProcessEnv): string[] {
  const raw = env.PATH ?? env.Path ?? '';
  return raw.split(path.delimiter).filter((dir) => dir.trim().length > 0);
}

function exists(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function findOnPath(names: string[], env: NodeJS.ProcessEnv): string | undefined {
  for (const dir of pathDirs(env)) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (exists(candidate)) return candidate;
    }
  }
  return undefined;
}

/**
 * Resolves Azure CLI so it can be spawned without a shell. On Windows `az` is a .cmd wrapper around the
 * bundled python.exe, so we call python directly with the same module arguments the wrapper uses.
 */
export function resolveAz(override: string | undefined, env: NodeJS.ProcessEnv = process.env): Executable {
  const isWindows = process.platform === 'win32';
  if (override) {
    if (isWindows && /python(\.exe)?$/i.test(override)) {
      return { file: override, prefixArgs: ['-IBm', 'azure.cli'], env: { AZ_INSTALLER: 'MSI' } };
    }
    return { file: override, prefixArgs: [], env: {} };
  }
  if (!isWindows) {
    return { file: findOnPath(['az'], env) ?? 'az', prefixArgs: [], env: {} };
  }
  const candidates: string[] = [];
  const onPath = findOnPath(['az.cmd'], env);
  if (onPath) candidates.push(path.resolve(path.dirname(onPath), '..', 'python.exe'));
  for (const root of [env.ProgramFiles, env['ProgramFiles(x86)']]) {
    if (root) candidates.push(path.join(root, 'Microsoft SDKs', 'Azure', 'CLI2', 'python.exe'));
  }
  const python = candidates.find(exists);
  if (python) return { file: python, prefixArgs: ['-IBm', 'azure.cli'], env: { AZ_INSTALLER: 'MSI' } };
  // Not found: return a name that will fail with ENOENT and be reported as a missing CLI.
  return { file: 'az.exe', prefixArgs: [], env: {} };
}

/** Resolves the Claude Code native executable (the npm shim on Windows is a .cmd file). */
export function resolveClaude(override: string | undefined, env: NodeJS.ProcessEnv = process.env): Executable {
  if (override) return { file: override, prefixArgs: [], env: {} };
  if (process.platform !== 'win32') {
    return { file: findOnPath(['claude'], env) ?? 'claude', prefixArgs: [], env: {} };
  }
  const direct = findOnPath(['claude.exe'], env);
  if (direct) return { file: direct, prefixArgs: [], env: {} };
  const shim = findOnPath(['claude.cmd'], env);
  if (shim) {
    const nativeExe = path.join(path.dirname(shim), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    if (exists(nativeExe)) return { file: nativeExe, prefixArgs: [], env: {} };
  }
  return { file: 'claude.exe', prefixArgs: [], env: {} };
}
