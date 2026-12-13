/**
 * Built-in commands that help the user write their own customizations with the agent: /init (AGENTS.md),
 * /create-skill, /create-agent and /create-prompt. They run in Agent mode; the formats here must match what
 * skills.ts, agents.ts and promptCommands.ts read.
 */

export interface CreatorPrompt {
  name: string;
  description: string;
  template: string;
}

const WHERE = (kind: string, folder: string) =>
  `Where to save it: in this project (${folder.replace('~/', '')} at the workspace root, shared with the team through the repository) or for me only (${folder}, used in every project). If I did not say, and it is not obvious, ask me with ask_user together with any other question. Prefer the project when the ${kind} is about this codebase. Writing to ~/.codepilot needs my approval — that is expected.`;

const AGENT_TOOLS =
  'read_file, list_dir, glob, grep, semantic_search, find_symbol, file_outline, go_to_definition, find_references, call_hierarchy, get_diagnostics, edit_file, write_file, run_command, web_search, web_fetch, todo_write, ask_user, skill — and MCP tools as mcp__<server>__* ';

export const CREATOR_PROMPTS: CreatorPrompt[] = [
  {
    name: 'init',
    description: 'Create or update AGENTS.md: project instructions for every request',
    template: `Create or improve AGENTS.md at the workspace root: the instructions CodePilot (and other coding agents) read with every request in this project.

1. Explore the project: the README and docs, the build and package files (package.json, pyproject.toml, Cargo.toml, go.mod, Makefile, …), CI configuration, the folder structure, and a few representative source and test files. Read the existing instruction files (AGENTS.md, CODEPILOT.md, CLAUDE.md, .github/copilot-instructions.md, .cursorrules) and keep what is still true in them.
2. Write what an agent needs and cannot quickly guess:
   - what the project is, in one or two sentences;
   - the exact commands to install, build, test, lint and run — and how to run a single test;
   - the layout: where the main parts live and how they depend on each other;
   - conventions and rules that differ from the defaults (style, architecture boundaries, things never to do, how changes are verified).
3. Keep it short (well under 150 lines): it is sent with every request. No generic advice like "write clean code", nothing a quick look at a file shows.
4. If AGENTS.md exists, edit it rather than replace it, and keep its owner's content. Finish with a summary of what you wrote.

$ARGUMENTS`,
  },
  {
    name: 'create-skill',
    description: 'Create a skill: instructions loaded when a task needs them',
    template: `Help me create a skill. A skill is a folder with a SKILL.md: instructions (and optional reference files, templates and scripts) for one kind of task. Only its name and description are always in context; the agent loads the rest when a request matches the description, and I can run it as /<name>. The format is the Agent Skills one that Claude Code, GitHub Copilot and Codex use too.

What I want: $ARGUMENTS

1. If it is unclear what the skill should do, ask me with ask_user. ${WHERE('skill', '~/.codepilot/skills/')}
2. Check the existing skills first (list_dir .codepilot/skills and ~/.codepilot/skills) so you don't duplicate one, and read the code, docs or examples the skill is about, so its instructions are concrete.
3. Create <skills folder>/<name>/SKILL.md:
   \`\`\`markdown
   ---
   name: <name: lower-case letters, digits and hyphens; the same as the folder>
   description: <what it does AND when to use it, third person, one or two sentences, e.g. "Writes database migrations for this project. Use when adding or changing tables, columns or indexes.">
   ---

   # <Title>

   <instructions: the steps, the commands, the conventions, a short example, the pitfalls>
   \`\`\`
   - The description decides when the skill is used: name the tasks, file types and words a matching request would contain.
   - Write instructions the agent can follow without guessing: exact commands and paths, not general advice.
   - Keep SKILL.md under about 300 lines. Put long reference material, templates and scripts in separate files in the skill's folder, and say in SKILL.md when to read or run each one (e.g. "For the full API, read reference/api.md").
4. Tell me what you created, and that it is used automatically when a request matches it, or directly with /<name>.`,
  },
  {
    name: 'create-agent',
    description: 'Create a custom agent the main agent can hand tasks to',
    template: `Help me create a custom agent: a specialist with its own instructions, tools and optionally model. The main agent hands it tasks with run_agent (it works in a fresh context and returns a report), and I can chat with it directly with /<name>.

What I want: $ARGUMENTS

1. If its job is unclear, ask me with ask_user. ${WHERE('agent', '~/.codepilot/agents/')}
2. Check the existing agents (list_dir .codepilot/agents and ~/.codepilot/agents) to avoid a duplicate, and look at the project so the instructions fit it.
3. Create <agents folder>/<name>.md:
   \`\`\`markdown
   ---
   name: <lower-case-with-hyphens>
   description: <what it does and when to use it — the main agent reads this to decide when to delegate, e.g. "Reviews code changes for bugs, security problems and missing tests. Use after making changes, before finishing.">
   tools: <optional, comma-separated: only the tools its job needs; leave out for every tool of its mode>
   mode: <optional: ask (read-only), plan (read-only, plans) or agent (edits files and runs commands)>
   model: <optional: a model id to use instead of the chat's model>
   ---

   <instructions written to the agent ("You are …"): its role, how to work step by step, what to check, and exactly what its final report must contain>
   \`\`\`
   - Tools: ${AGENT_TOOLS}. A reviewer or researcher needs only read tools; an agent that fixes things needs edit_file, write_file and run_command as well.
   - It starts with no memory of the conversation, so its instructions must say everything it needs to know about how to do its job.
4. Tell me what you created and how to use it: the main agent delegates to it when a task matches its description, or I type /<name> <request>.`,
  },
  {
    name: 'create-prompt',
    description: 'Create a reusable prompt that runs as a slash command',
    template: `Help me create a prompt file: a prompt I reuse, run as the slash command /<name>.

What I want: $ARGUMENTS

1. If the prompt's purpose is unclear, ask me with ask_user. ${WHERE('prompt', '~/.codepilot/prompts/')}
2. Create <prompts folder>/<name>.md (the file name is the command):
   \`\`\`markdown
   ---
   description: <one line, shown in the / menu>
   mode: <optional: ask, plan or agent — the mode to run in>
   selection: <optional: true to attach the editor selection or the current file>
   ---

   <the prompt. $ARGUMENTS is replaced by what I type after the command>
   \`\`\`
   Write a precise prompt: the task, what to look at, the output format.
3. Tell me what you created and how to run it.`,
  },
];
