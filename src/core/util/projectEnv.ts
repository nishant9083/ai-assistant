/**
 * Language environments found in the workspace, activated for every run_command whatever the shell:
 * a Python virtual environment or a conda environment inside the project, and node_modules/.bin.
 *
 * Activation is done the way the activate scripts do it — environment variables and PATH entries —
 * so it works the same in bash, PowerShell, cmd and the rest, without sourcing anything.
 */
import * as fs from 'fs';
import * as path from 'path';

export interface ProjectEnv {
  kind: 'venv' | 'conda' | 'node';
  /** absolute folder of the environment */
  dir: string;
  /** workspace-relative folder, for messages */
  name: string;
  /** folders put in front of PATH */
  bin: string[];
  /** variables set */
  vars: Record<string, string>;
  /** variables removed */
  unset?: string[];
}

export interface EnvProbe {
  platform: NodeJS.Platform;
  exists(p: string): boolean;
}

const realProbe = (): EnvProbe => ({ platform: process.platform, exists: p => fs.existsSync(p) });

/** Folders where projects usually keep their Python environment, in order of preference. */
const PY_DIRS = ['.venv', 'venv', 'env', '.env', '.conda'];

export function detectProjectEnvs(root: string | undefined, probe: EnvProbe = realProbe()): ProjectEnv[] {
  if (!root) {
    return [];
  }
  const p = probe.platform === 'win32' ? path.win32 : path.posix;
  const win = probe.platform === 'win32';
  const out: ProjectEnv[] = [];

  for (const name of PY_DIRS) {
    const dir = p.join(root, name);
    if (probe.exists(p.join(dir, 'pyvenv.cfg'))) {
      out.push({
        kind: 'venv',
        dir,
        name,
        bin: [p.join(dir, win ? 'Scripts' : 'bin')],
        vars: { VIRTUAL_ENV: dir, VIRTUAL_ENV_PROMPT: name },
        unset: ['PYTHONHOME'],
      });
      break;
    }
    if (probe.exists(p.join(dir, 'conda-meta'))) {
      out.push({
        kind: 'conda',
        dir,
        name,
        // what `conda activate` puts on PATH
        bin: win
          ? [
              dir,
              p.join(dir, 'Library', 'mingw-w64', 'bin'),
              p.join(dir, 'Library', 'usr', 'bin'),
              p.join(dir, 'Library', 'bin'),
              p.join(dir, 'Scripts'),
              p.join(dir, 'bin'),
            ]
          : [p.join(dir, 'bin')],
        vars: { CONDA_PREFIX: dir, CONDA_DEFAULT_ENV: dir },
        unset: ['PYTHONHOME'],
      });
      break;
    }
  }

  const nodeBin = p.join(root, 'node_modules', '.bin');
  if (probe.exists(nodeBin)) {
    out.push({ kind: 'node', dir: nodeBin, name: 'node_modules/.bin', bin: [nodeBin], vars: {} });
  }
  return out;
}

/** The environment variables with the given environments activated (the input is not changed). */
export function activateEnvs(
  env: Record<string, string | undefined>,
  envs: ProjectEnv[],
  platform: NodeJS.Platform = process.platform
): Record<string, string | undefined> {
  if (!envs.length) {
    return env;
  }
  const win = platform === 'win32';
  const out = { ...env };
  // Windows variable names are case-insensitive, and a copied process.env has "Path"
  const keyOf = (name: string) => (win ? Object.keys(out).find(k => k.toLowerCase() === name.toLowerCase()) : undefined) ?? name;
  for (const e of envs) {
    for (const name of e.unset ?? []) {
      delete out[keyOf(name)];
    }
    for (const [k, v] of Object.entries(e.vars)) {
      out[keyOf(k)] = v;
    }
  }
  const pathKey = keyOf('PATH');
  const sep = win ? ';' : ':';
  const front = envs.flatMap(e => e.bin);
  const norm = (d: string) => (win ? d.toLowerCase() : d);
  const wanted = new Set(front.map(norm));
  const rest = (out[pathKey] ?? '').split(sep).filter(d => d && !wanted.has(norm(d)));
  out[pathKey] = [...front, ...rest].join(sep);
  return out;
}

/** One line for the system prompt and the command header, e.g. "Python venv .venv, node_modules/.bin". */
export function describeEnvs(envs: ProjectEnv[]): string {
  return envs.map(e => (e.kind === 'venv' ? `Python venv ${e.name}` : e.kind === 'conda' ? `conda env ${e.name}` : e.name)).join(', ');
}
