/**
 * tree-sitter parsing (WebAssembly, from @vscode/tree-sitter-wasm — the grammars VS Code itself uses),
 * and per-language knowledge of which syntax nodes are definitions.
 */
import { createRequire } from 'module';
import * as path from 'path';
import type { Language as TsLanguage, Node as TsNode, Parser as TsParser } from '@vscode/tree-sitter-wasm';

export type SyntaxNode = TsNode;

export interface LanguageSpec {
  /** grammar file: tree-sitter-<grammar>.wasm */
  grammar: string;
  /** definition node types and the kind they are reported as */
  defs: Record<string, string>;
  /** nodes that wrap a definition (export, decorators, templates): the definition is inside */
  wrappers?: string[];
  /** variable declarations that are definitions when their value is a function or class */
  variableDecls?: string[];
}

const JS_DEFS: Record<string, string> = {
  function_declaration: 'function',
  generator_function_declaration: 'function',
  class_declaration: 'class',
  class: 'class',
  method_definition: 'method',
};
const TS_DEFS: Record<string, string> = {
  ...JS_DEFS,
  abstract_class_declaration: 'class',
  interface_declaration: 'interface',
  type_alias_declaration: 'type',
  enum_declaration: 'enum',
  internal_module: 'namespace',
  module: 'module',
};
const JS_LIKE = { wrappers: ['export_statement'], variableDecls: ['lexical_declaration', 'variable_declaration'] };

export const LANGUAGES: Record<string, LanguageSpec> = {
  typescript: { grammar: 'typescript', defs: TS_DEFS, ...JS_LIKE },
  tsx: { grammar: 'tsx', defs: TS_DEFS, ...JS_LIKE },
  javascript: { grammar: 'javascript', defs: JS_DEFS, ...JS_LIKE },
  python: {
    grammar: 'python',
    defs: { function_definition: 'function', class_definition: 'class' },
    wrappers: ['decorated_definition'],
  },
  go: {
    grammar: 'go',
    defs: { function_declaration: 'function', method_declaration: 'method', type_declaration: 'type' },
  },
  rust: {
    grammar: 'rust',
    defs: {
      function_item: 'function',
      struct_item: 'struct',
      enum_item: 'enum',
      trait_item: 'trait',
      impl_item: 'impl',
      mod_item: 'module',
      macro_definition: 'macro',
      union_item: 'struct',
    },
  },
  java: {
    grammar: 'java',
    defs: {
      class_declaration: 'class',
      interface_declaration: 'interface',
      enum_declaration: 'enum',
      record_declaration: 'class',
      annotation_type_declaration: 'interface',
      method_declaration: 'method',
      constructor_declaration: 'constructor',
    },
  },
  csharp: {
    grammar: 'c-sharp',
    defs: {
      namespace_declaration: 'namespace',
      class_declaration: 'class',
      struct_declaration: 'struct',
      interface_declaration: 'interface',
      enum_declaration: 'enum',
      record_declaration: 'class',
      method_declaration: 'method',
      constructor_declaration: 'constructor',
      property_declaration: 'property',
    },
  },
  cpp: {
    grammar: 'cpp',
    defs: {
      function_definition: 'function',
      class_specifier: 'class',
      struct_specifier: 'struct',
      enum_specifier: 'enum',
      namespace_definition: 'namespace',
    },
    wrappers: ['template_declaration'],
  },
  ruby: {
    grammar: 'ruby',
    defs: { method: 'method', singleton_method: 'method', class: 'class', module: 'module' },
  },
  php: {
    grammar: 'php',
    defs: {
      function_definition: 'function',
      class_declaration: 'class',
      interface_declaration: 'interface',
      trait_declaration: 'trait',
      enum_declaration: 'enum',
      method_declaration: 'method',
      namespace_definition: 'namespace',
    },
  },
};

const EXTENSIONS: Record<string, string> = {
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'javascript',
  '.py': 'python',
  '.pyi': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.cs': 'csharp',
  '.c': 'cpp',
  '.h': 'cpp',
  '.cc': 'cpp',
  '.cpp': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.hh': 'cpp',
  '.hxx': 'cpp',
  '.rb': 'ruby',
  '.php': 'php',
};

/** The language id for a file that has a grammar, else undefined. */
export function languageOf(file: string): string | undefined {
  return EXTENSIONS[path.extname(file).toLowerCase()];
}

// ------------------------------------------------------------------ loading

type TreeSitter = typeof import('@vscode/tree-sitter-wasm');

declare const __non_webpack_require__: NodeJS.Require | undefined;
/** Node's own require: the package is not bundled (it loads .wasm files from its own folder). */
const nodeRequire: NodeJS.Require = typeof __non_webpack_require__ === 'function' ? __non_webpack_require__ : createRequire(__filename);

let runtime: Promise<TreeSitter> | undefined;
const languages = new Map<string, Promise<TsLanguage>>();
const parsers = new Map<string, TsParser>();

function load(): Promise<TreeSitter> {
  return (runtime ??= (async () => {
    const ts = nodeRequire('@vscode/tree-sitter-wasm') as TreeSitter;
    await ts.Parser.init();
    return ts;
  })());
}

/** A parser for the language (cached), or undefined if the grammar can't be loaded. */
export async function parserFor(language: string): Promise<TsParser | undefined> {
  const spec = LANGUAGES[language];
  if (!spec) {
    return undefined;
  }
  const hit = parsers.get(language);
  if (hit) {
    return hit;
  }
  const ts = await load();
  let lang = languages.get(spec.grammar);
  if (!lang) {
    const file = path.join(path.dirname(nodeRequire.resolve('@vscode/tree-sitter-wasm')), `tree-sitter-${spec.grammar}.wasm`);
    lang = ts.Language.load(file);
    languages.set(spec.grammar, lang);
  }
  const parser = new ts.Parser();
  parser.setLanguage(await lang);
  parsers.set(language, parser);
  return parser;
}

// ------------------------------------------------------------------ definitions

/** A definition found in the syntax tree. Lines are 1-based, inclusive. */
export interface Definition {
  name: string;
  kind: string;
  /** enclosing definitions, outermost first */
  container: string[];
  startLine: number;
  endLine: number;
  children: Definition[];
}

const NAME_TYPES = new Set([
  'identifier',
  'type_identifier',
  'property_identifier',
  'field_identifier',
  'constant',
  'name',
  'qualified_identifier',
  'scoped_identifier',
]);

function firstNamed(node: SyntaxNode, types: Set<string>): SyntaxNode | undefined {
  for (const c of node.namedChildren) {
    if (c && types.has(c.type)) {
      return c;
    }
  }
  return undefined;
}

/** A definition's name: its name field, or what a declaration names (C++ declarators, Go type specs, Rust impls). */
function nameOf(node: SyntaxNode): string | undefined {
  const field = node.childForFieldName('name');
  if (field) {
    return field.text;
  }
  if (node.type === 'impl_item') {
    const trait = node.childForFieldName('trait')?.text;
    const type = node.childForFieldName('type')?.text;
    return trait ? `${trait} for ${type}` : type;
  }
  if (node.type === 'type_declaration') {
    return firstNamed(node, new Set(['type_spec', 'type_alias']))?.childForFieldName('name')?.text;
  }
  // C/C++: the name is inside the declarator chain
  let d = node.childForFieldName('declarator');
  for (let i = 0; d && i < 6; i++) {
    if (NAME_TYPES.has(d.type) || d.type === 'destructor_name' || d.type === 'operator_name') {
      return d.text;
    }
    d = d.childForFieldName('declarator') ?? firstNamed(d, NAME_TYPES) ?? null;
  }
  return firstNamed(node, NAME_TYPES)?.text;
}

const FUNCTION_VALUES = new Set(['arrow_function', 'function_expression', 'function', 'generator_function', 'class']);

/** `const x = () => …` / `const X = class …`: name and kind, else undefined. */
function variableDefinition(node: SyntaxNode): { name: string; kind: string } | undefined {
  const decl = firstNamed(node, new Set(['variable_declarator']));
  const value = decl?.childForFieldName('value');
  const name = decl?.childForFieldName('name')?.text;
  if (!name || !value || !FUNCTION_VALUES.has(value.type)) {
    return undefined;
  }
  return { name, kind: value.type === 'class' ? 'class' : 'function' };
}

const CONTAINER_KINDS = new Set(['class', 'interface', 'struct', 'trait', 'impl', 'module', 'namespace', 'enum']);

/** The definitions directly or indirectly under `node`, nested by containment. */
export function findDefinitions(node: SyntaxNode, spec: LanguageSpec, container: string[] = []): Definition[] {
  const out: Definition[] = [];
  for (const child of node.namedChildren) {
    if (!child) {
      continue;
    }
    // the outer node keeps decorators / export keywords in the range
    let inner = child;
    while (spec.wrappers?.includes(inner.type)) {
      const wrapped = inner.namedChildren.find(
        c => c && (spec.defs[c.type] || spec.wrappers?.includes(c.type) || spec.variableDecls?.includes(c.type))
      );
      if (!wrapped) {
        break;
      }
      inner = wrapped;
    }
    let kind: string | undefined = spec.defs[inner.type];
    let name = kind ? nameOf(inner) : undefined;
    if (!kind && spec.variableDecls?.includes(inner.type)) {
      const v = variableDefinition(inner);
      kind = v?.kind;
      name = v?.name;
    }
    if (kind) {
      const label = name ?? kind;
      out.push({
        name: label,
        kind,
        container,
        startLine: child.startPosition.row + 1,
        endLine: child.endPosition.row + 1,
        // members of classes, modules, …; a function's local helpers are not listed
        children: CONTAINER_KINDS.has(kind) ? findDefinitions(inner, spec, [...container, label]) : [],
      });
    } else if (child.namedChildCount > 0 && !spec.variableDecls?.includes(inner.type)) {
      // bodies, blocks and other structure: look inside (e.g. a class body, a namespace block)
      out.push(...findDefinitions(child, spec, container));
    }
  }
  return out;
}
