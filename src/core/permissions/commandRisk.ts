/**
 * Static risk classification of shell commands. Deliberately conservative:
 * anything not recognised as safe is "unknown" (Auto mode then asks or consults a model).
 */

export type CommandRisk = 'safe' | 'unknown' | 'dangerous';

export interface CommandAssessment {
  risk: CommandRisk;
  reason: string;
}

/** Split a command line into simple commands on ; && || | & and newlines, respecting quotes. */
export function splitCommand(cmd: string): { parts: string[]; hasRedirect: boolean; hasSubshell: boolean } {
  const parts: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let hasRedirect = false;
  let hasSubshell = false;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      if (c === quote) {
        quote = null;
      } else if (quote === '"' && c === '$' && cmd[i + 1] === '(') {
        hasSubshell = true;
      }
      cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      cur += c;
      continue;
    }
    if (c === '`' || (c === '$' && cmd[i + 1] === '(')) {
      hasSubshell = true;
    }
    if (c === '>') {
      // ignore 2>&1 and >/dev/null / > $null style redirects
      const rest = cmd.slice(i + 1).trimStart();
      const prev = cmd[i - 1];
      if (!(prev === '2' && rest.startsWith('&1')) && !/^(&1|\/dev\/null|\$null|nul\b)/i.test(rest.replace(/^>/, '').trimStart())) {
        hasRedirect = true;
      }
    }
    // "2>&1" / ">&2": the & belongs to the redirect, not a command separator
    if (c === '&' && cmd[i - 1] === '>') {
      cur += c;
      continue;
    }
    if (c === ';' || c === '\n' || c === '|' || c === '&') {
      if (cur.trim()) {
        parts.push(cur.trim());
      }
      cur = '';
      if ((c === '|' || c === '&') && cmd[i + 1] === c) {
        i++;
      }
      continue;
    }
    cur += c;
  }
  if (cur.trim()) {
    parts.push(cur.trim());
  }
  return { parts, hasRedirect, hasSubshell };
}

function tokens(part: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(part))) {
    out.push(m[1] ?? m[2] ?? m[3]);
  }
  // drop leading env assignments (FOO=bar cmd)
  while (out.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(out[0])) {
    out.shift();
  }
  return out;
}

const DANGEROUS_CMDS = new Set([
  'rm',
  'rmdir',
  'del',
  'erase',
  'rd',
  'format',
  'mkfs',
  'dd',
  'shutdown',
  'reboot',
  'halt',
  'poweroff',
  'kill',
  'killall',
  'pkill',
  'taskkill',
  'chmod',
  'chown',
  'chgrp',
  'sudo',
  'su',
  'doas',
  'runas',
  'remove-item',
  'ri',
  'stop-process',
  'stop-computer',
  'restart-computer',
  'set-executionpolicy',
  'reg',
  'regedit',
  'diskpart',
  'bcdedit',
  'cipher',
  'takeown',
  'icacls',
  'net',
  'sc',
  'schtasks',
  'crontab',
  'systemctl',
  'service',
  'launchctl',
  'iptables',
  'ufw',
  'netsh',
  'mount',
  'umount',
  'curl',
  'wget',
  'invoke-webrequest',
  'iwr',
  'invoke-restmethod',
  'irm',
  'invoke-expression',
  'iex',
  'ssh',
  'scp',
  'rsync',
  'ftp',
  'nc',
  'ncat',
  'telnet',
  'eval',
  'exec',
  'source',
]);

const WRITE_CMDS = new Set([
  'mv',
  'move',
  'cp',
  'copy',
  'xcopy',
  'robocopy',
  'ren',
  'rename',
  'touch',
  'mkdir',
  'md',
  'ln',
  'move-item',
  'copy-item',
  'rename-item',
  'new-item',
  'set-content',
  'add-content',
  'out-file',
  'tee',
  'clear-content',
  'sed',
  'truncate',
  'patch',
]);

const SAFE_CMDS = new Set([
  'ls',
  'dir',
  'pwd',
  'cd',
  'echo',
  'cat',
  'type',
  'head',
  'tail',
  'less',
  'more',
  'wc',
  'sort',
  'uniq',
  'cut',
  'tr',
  'diff',
  'cmp',
  'file',
  'stat',
  'du',
  'df',
  'which',
  'where',
  'whereis',
  'whoami',
  'date',
  'env',
  'printenv',
  'uname',
  'hostname',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'ag',
  'tree',
  'basename',
  'dirname',
  'realpath',
  'readlink',
  'test',
  'true',
  'false',
  'printf',
  'jq',
  'ps',
  'top',
  'free',
  'get-childitem',
  'gci',
  'get-content',
  'gc',
  'select-string',
  'sls',
  'test-path',
  'get-location',
  'resolve-path',
  'get-item',
  'get-command',
  'get-process',
  'measure-object',
  'select-object',
  'where-object',
  'sort-object',
  'format-table',
  'format-list',
  'write-output',
  'write-host',
  'out-string',
  'tsc',
  'eslint',
  'prettier',
  'jest',
  'vitest',
  'mocha',
  'pytest',
  'ruff',
  'mypy',
  'flake8',
  'black',
  'pylint',
  'rustc',
  'gofmt',
  'clang-format',
  'shellcheck',
  'hadolint',
]);

/** subcommands of multi-purpose tools that are read-only / local builds+tests */
const SAFE_SUB: Record<string, RegExp> = {
  git: /^(status|diff|log|show|branch( --list| -a| -r| -v|$)|remote( -v|$)|rev-parse|ls-files|blame|describe|tag( -l|$)|config --get|stash list|shortlog|grep)\b/,
  npm: /^(test|t|run (test|lint|build|typecheck|check|compile|format:check)|ls|list|outdated|view|-v|--version|config get|audit$)\b/,
  pnpm: /^(test|run (test|lint|build|typecheck|check|compile)|ls|list|outdated|-v|--version)\b/,
  yarn: /^(test|run (test|lint|build|typecheck|check|compile)|lint|build|list|outdated|-v|--version)\b/,
  bun: /^(test|run (test|lint|build|typecheck))\b/,
  npx: /^(tsc|eslint|prettier --check|jest|vitest|mocha)\b/,
  node: /^(-v|--version|-e|-p|--check)\b|^[\w./\\-]+\.(js|mjs|cjs)$/,
  python: /^(-V|--version|-m (pytest|unittest|mypy|ruff|flake8|pylint|black --check|compileall))\b/,
  python3: /^(-V|--version|-m (pytest|unittest|mypy|ruff|flake8|pylint|black --check|compileall))\b/,
  py: /^(-V|--version|-m (pytest|unittest|mypy))\b/,
  pip: /^(list|show|freeze|-V|--version|check)\b/,
  cargo: /^(test|build|check|clippy|fmt --check|tree|metadata|--version)\b/,
  go: /^(test|build|vet|fmt|list|version|env)\b/,
  dotnet: /^(test|build|--version|--info|list)\b/,
  mvn: /^(test|compile|verify|-v|--version)\b/,
  gradle: /^(test|build|check|--version)\b/,
  './gradlew': /^(test|build|check)\b/,
  make: /^(test|check|lint|build|all)?\s*$/,
  docker: /^(ps|images|version|info|logs)\b/,
  kubectl: /^(get|describe|logs|version|config view)\b/,
};

/** subcommands that are dangerous even though the tool is common */
const DANGEROUS_SUB: Record<string, RegExp> = {
  git: /^(push|reset --hard|clean|checkout --(?=\s)|checkout \.(?=\s|$)|restore|rebase|filter-branch|update-ref|gc --prune|reflog expire|branch -D|stash (drop|clear)|commit --amend)(?=\s|$)/,
  npm: /^(publish|unpublish|deprecate|owner|access|token|adduser|login)\b/,
  docker: /^(rm|rmi|system prune|volume rm|kill|stop)\b/,
  kubectl: /^(delete|apply|create|replace|patch|scale|drain|cordon)\b/,
  find: /(-delete|-exec|-execdir|-ok)\b/,
};

function classifyPart(part: string): CommandAssessment {
  const t = tokens(part);
  if (t.length === 0) {
    return { risk: 'safe', reason: 'empty' };
  }
  const exe = t[0]
    .replace(/^.*[\\/]/, '')
    .replace(/\.(exe|cmd|bat|ps1)$/i, '')
    .toLowerCase();
  const rest = t.slice(1).join(' ');

  if (DANGEROUS_CMDS.has(exe)) {
    return { risk: 'dangerous', reason: `"${exe}" can delete data, change the system or access the network` };
  }
  const dsub = DANGEROUS_SUB[exe];
  if (dsub && dsub.test(rest)) {
    return { risk: 'dangerous', reason: `"${exe} ${t[1] ?? ''}" changes history, publishes or deletes` };
  }
  if (WRITE_CMDS.has(exe)) {
    return { risk: 'unknown', reason: `"${exe}" modifies files` };
  }
  if (SAFE_CMDS.has(exe)) {
    if (exe === 'sed' && /-i\b/.test(rest)) {
      return { risk: 'unknown', reason: 'sed -i edits files in place' };
    }
    return { risk: 'safe', reason: `"${exe}" is read-only or a local check` };
  }
  const ssub = SAFE_SUB[exe];
  if (ssub) {
    return ssub.test(rest)
      ? { risk: 'safe', reason: `"${exe} ${t[1] ?? ''}" is a read-only or local build/test command` }
      : { risk: 'unknown', reason: `"${exe} ${t[1] ?? ''}" is not on the safe list` };
  }
  if (exe === 'find') {
    return { risk: 'safe', reason: 'find without -delete/-exec' };
  }
  return { risk: 'unknown', reason: `"${exe}" is not a recognised command` };
}

export function assessCommand(command: string): CommandAssessment {
  const { parts, hasRedirect, hasSubshell } = splitCommand(command);
  if (parts.length === 0) {
    return { risk: 'unknown', reason: 'empty command' };
  }
  const rank = { safe: 0, unknown: 1, dangerous: 2 };
  let worst: CommandAssessment = classifyPart(parts[0]);
  for (const p of parts.slice(1)) {
    const a = classifyPart(p);
    if (rank[a.risk] > rank[worst.risk]) {
      worst = a;
    }
  }
  // piping downloaded content into a shell
  if (/\b(curl|wget|iwr|invoke-webrequest)\b[^|]*\|\s*(sh|bash|zsh|iex|invoke-expression|python|node)\b/i.test(command)) {
    return { risk: 'dangerous', reason: 'pipes downloaded content into an interpreter' };
  }
  if (worst.risk === 'safe' && hasRedirect) {
    return { risk: 'unknown', reason: 'redirects output into a file' };
  }
  if (worst.risk === 'safe' && hasSubshell) {
    return { risk: 'unknown', reason: 'contains command substitution' };
  }
  return worst;
}

/** Rule suggestion for "allow similar commands": first word (+ subcommand) followed by *. */
export function commandRulePrefix(command: string): string {
  const first = splitCommand(command).parts[0] ?? command;
  const t = tokens(first);
  const exe = t[0] ?? '';
  const multi = /^(git|npm|pnpm|yarn|bun|npx|cargo|go|dotnet|python3?|py|pip|mvn|gradle|docker|kubectl|make)$/i.test(
    exe.replace(/\.(exe|cmd)$/i, '')
  );
  const prefix = multi && t[1] ? `${exe} ${t[1]}${t[1] === 'run' && t[2] ? ` ${t[2]}` : ''}` : exe;
  return `${prefix}*`;
}
