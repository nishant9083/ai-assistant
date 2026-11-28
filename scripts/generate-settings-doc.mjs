// Generates docs/settings.md from package.json so the reference never drifts from the extension.
// Run: npm run docs:settings
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const { configuration, commands, keybindings } = pkg.contributes;

const cell = s =>
  String(s ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n+/g, ' ');
const fmt = v => (v === undefined ? '' : '`' + JSON.stringify(v) + '`');
const desc = p => {
  let d = p.markdownDescription ?? p.description ?? '';
  if (p.enum) {
    const notes = p.enumDescriptions ?? [];
    d += ' ' + p.enum.map((e, i) => `\`${e}\`${notes[i] ? `: ${notes[i]}` : ''}`).join('; ') + '.';
  }
  // #ai-assistant.x# setting links → plain code
  return cell(d.replace(/`?#(ai-assistant\.[\w.]+)#`?/g, '`$1`'));
};

const out = [
  '---',
  'title: Settings reference',
  '---',
  '',
  '# Settings reference',
  '',
  '<!-- Generated from package.json by `npm run docs:settings`. Do not edit by hand. -->',
  '',
  'Open them with **CodePilot: Open Settings** or search `@ext:nishant-vscode-ext.code-pilot` in the Settings editor.',
  'Every setting can be set for the user or per workspace.',
  '',
];

for (const group of [...configuration].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
  if (group.title === 'Deprecated') {
    continue;
  }
  out.push(`## ${group.title}`, '', '| Setting | Default | Description |', '|---|---|---|');
  for (const [key, p] of Object.entries(group.properties)) {
    out.push(`| \`${key}\` | ${fmt(p.default)} | ${desc(p)} |`);
  }
  out.push('');
}

const keys = new Map();
for (const k of keybindings ?? []) {
  keys.set(k.command, `${k.key}${k.mac ? ` (macOS: ${k.mac})` : ''}`);
}
const hidden = new Set((pkg.contributes.menus.commandPalette ?? []).filter(m => m.when === 'false').map(m => m.command));
out.push(
  '## Commands',
  '',
  'Run them from the Command Palette (**Ctrl+Shift+P** / **Cmd+Shift+P**).',
  '',
  '| Command | Shortcut |',
  '|---|---|'
);
for (const c of commands) {
  if (!hidden.has(c.command)) {
    out.push(`| ${c.category ? `${c.category}: ` : ''}${cell(c.title)} | ${keys.get(c.command) ?? ''} |`);
  }
}
out.push('');

const deprecated = configuration.find(g => g.title === 'Deprecated');
if (deprecated) {
  out.push('## Renamed settings (1.x)', '', 'These are migrated automatically on first start.', '', '| Old setting | Note |', '|---|---|');
  for (const [key, p] of Object.entries(deprecated.properties)) {
    out.push(`| \`${key}\` | ${cell((p.markdownDeprecationMessage ?? '').replace(/`?#(ai-assistant\.[\w.]+)#`?/g, '`$1`'))} |`);
  }
  out.push('');
}

writeFileSync(join(root, 'docs', 'settings.md'), out.join('\n'));
console.log('docs/settings.md written');
