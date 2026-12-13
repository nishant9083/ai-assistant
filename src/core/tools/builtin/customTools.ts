/** Tools for the user's customizations: skill (load a skill's instructions and files) and run_agent (custom agents). */
import * as fs from 'fs/promises';
import * as path from 'path';
import type { Host } from '../../host';
import { loadAgents } from '../../customization/agents';
import { sourcesOf } from '../../customization/locations';
import { loadSkills, Skill, skillFiles, skillInstructions } from '../../customization/skills';
import { isInside, looksBinary } from '../fsutil';
import { Tool, ToolError, truncate } from '../types';

const SKILL_FILE_BYTES = 512 * 1024;

// ------------------------------------------------------------------ skill

interface SkillArgs {
  name: string;
  file?: string;
}

function findSkill(host: Host, name: string): Skill {
  const skills = loadSkills(sourcesOf(host)).filter(s => s.modelInvocable);
  const wanted = name.trim().replace(/^\//, '').toLowerCase();
  const skill = skills.find(s => s.name === wanted);
  if (!skill) {
    throw new ToolError(`There is no skill "${name}". Skills: ${skills.map(s => s.name).join(', ') || 'none'}.`);
  }
  return skill;
}

export const skillTool: Tool<SkillArgs> = {
  name: 'skill',
  description:
    'Load a skill: instructions written for a kind of task, listed under "Skills" in your instructions. Call it before you start a task that a skill describes, then follow what it says. To read one of the files a skill refers to (references, templates, scripts), call it again with `file`.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'The skill name, as listed' },
      file: { type: 'string', description: "Optional: a file of the skill, relative to the skill's folder (e.g. reference/forms.md)" },
    },
    required: ['name'],
  },
  // only reads the user's own instruction files
  risk: 'none',
  modes: ['ask', 'plan', 'agent'],
  available: host => loadSkills(sourcesOf(host)).some(s => s.modelInvocable),
  summarize: a => (a.file ? `Read ${a.file} of skill ${a.name}` : `Load skill ${a.name}`),
  async execute(a, ctx) {
    const skill = findSkill(ctx.host, a.name);
    const folder = skill.dir.replace(/\\/g, '/');
    if (a.file) {
      const abs = path.resolve(skill.dir, a.file.replace(/^\.?[\\/]/, ''));
      if (!isInside(skill.dir, abs)) {
        throw new ToolError(`"${a.file}" is outside the folder of skill ${skill.name}.`);
      }
      const st = await fs.stat(abs).catch(() => undefined);
      if (!st?.isFile()) {
        const { files } = skillFiles(skill);
        throw new ToolError(`Skill ${skill.name} has no file "${a.file}". Its files: ${files.join(', ') || 'none besides SKILL.md'}.`);
      }
      if (st.size > SKILL_FILE_BYTES) {
        throw new ToolError(
          `${a.file} is ${Math.round(st.size / 1024)} KB, too large to load here. Read parts of it with run_command or grep in ${folder}.`
        );
      }
      const buf = await fs.readFile(abs);
      if (looksBinary(buf)) {
        return { content: `${folder}/${a.file} is a binary file (${st.size} bytes). Use it by path, e.g. from run_command.` };
      }
      return { content: truncate(`${folder}/${a.file.replace(/\\/g, '/')}\n\n${buf.toString('utf8')}`, ctx.maxResultChars) };
    }
    const { files, truncated } = skillFiles(skill);
    const lines = [`# Skill: ${skill.name}`, `Folder: ${folder}`, '', skillInstructions(skill)];
    if (files.length) {
      lines.push(
        '',
        `Files in this skill${truncated ? ' (first ' + files.length + ')' : ''}: ${files.join(', ')}`,
        `Load one with skill (name "${skill.name}", file "<path>"). Scripts run from run_command by full path, e.g. ${folder}/${files.find(f => /\.(py|js|sh|ps1|ts)$/.test(f)) ?? files[0]}.`
      );
    }
    return { content: truncate(lines.join('\n'), ctx.maxResultChars) };
  },
};

// ------------------------------------------------------------------ run_agent

interface RunAgentArgs {
  agent: string;
  task: string;
}

export const runAgentTool: Tool<RunAgentArgs> = {
  name: 'run_agent',
  description:
    'Hand a task to one of the agents listed under "Agents" in your instructions. The agent starts fresh: it does not see this conversation, so put everything it needs in `task` (the goal, relevant files, constraints, what to report). It works with its own tools and returns its final report as the result. Use it for work that matches an agent\'s description, or to keep a long investigation out of your own context.',
  parameters: {
    type: 'object',
    properties: {
      agent: { type: 'string', description: 'The agent name, as listed' },
      task: { type: 'string', description: 'A complete, self-contained description of the task and of what to report back' },
    },
    required: ['agent', 'task'],
  },
  // what the agent does goes through the normal permission checks, call by call
  risk: 'none',
  sequential: true,
  modes: ['ask', 'plan', 'agent'],
  available: host => loadAgents(sourcesOf(host)).length > 0,
  summarize: a => {
    const task = String(a.task ?? '')
      .split('\n')[0]
      .slice(0, 70);
    return `Agent ${a.agent}: ${task}${String(a.task ?? '').length > 70 ? '…' : ''}`;
  },
  async execute(a, ctx) {
    if (!ctx.runAgent) {
      throw new ToolError('Agents cannot start other agents. Do the work yourself.');
    }
    return ctx.runAgent(a.agent, a.task);
  },
};
