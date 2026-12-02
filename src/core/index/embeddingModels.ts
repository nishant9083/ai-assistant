/**
 * Embedding models: which to suggest, which installed one to use, and how each expects its input.
 * Many embedding models are trained with fixed prefixes for queries and documents; using them
 * makes a clear difference to search quality.
 */
import type { ModelInfo } from '../providers/types';

export interface RecommendedEmbeddingModel {
  id: string;
  /** approximate download size */
  size: string;
  note: string;
}

/** Suggested downloads, the first is the default (all in the Ollama library). */
export const RECOMMENDED_EMBEDDING_MODELS: RecommendedEmbeddingModel[] = [
  { id: 'embeddinggemma', size: '~620 MB', note: 'Google EmbeddingGemma (300M): good on code, 100+ languages' },
  { id: 'nomic-embed-text', size: '~270 MB', note: 'Smallest download, long context (8K tokens)' },
  { id: 'qwen3-embedding:0.6b', size: '~640 MB', note: 'Qwen3 Embedding: strong on code and many languages' },
];

/** How a model wants queries and documents written. `title` is e.g. the file path of a code chunk. */
export interface EmbeddingFormat {
  query(text: string): string;
  document(text: string, title?: string): string;
}

const PLAIN: EmbeddingFormat = { query: t => t, document: (t, title) => (title ? `${title}\n${t}` : t) };

const RETRIEVAL_TASK = 'Given a question about a codebase, retrieve the code or documentation that answers it';

const FORMATS: { match: RegExp; format: EmbeddingFormat }[] = [
  {
    match: /embeddinggemma/i,
    format: {
      query: t => `task: code retrieval | query: ${t}`,
      document: (t, title) => `title: ${title ?? 'none'} | text: ${t}`,
    },
  },
  {
    match: /nomic-embed/i,
    format: { query: t => `search_query: ${t}`, document: (t, title) => `search_document: ${title ? `${title}\n` : ''}${t}` },
  },
  {
    match: /qwen3-embedding/i,
    format: { query: t => `Instruct: ${RETRIEVAL_TASK}\nQuery:${t}`, document: PLAIN.document },
  },
  {
    match: /mxbai-embed|snowflake-arctic-embed|bge-(small|base|large)/i,
    format: { query: t => `Represent this sentence for searching relevant passages: ${t}`, document: PLAIN.document },
  },
  {
    match: /(^|[/:_-])e5([/:_.-]|$)/i,
    format: { query: t => `query: ${t}`, document: (t, title) => `passage: ${title ? `${title}\n` : ''}${t}` },
  },
];

export function embeddingFormat(model: string): EmbeddingFormat {
  return FORMATS.find(f => f.match.test(model))?.format ?? PLAIN;
}

const baseName = (id: string) => id.replace(/:latest$/, '');

/**
 * The embedding model to use: the configured one if it is installed, otherwise the first installed
 * embedding model (recommended ones first). undefined when none is installed.
 */
export function pickEmbeddingModel(models: ModelInfo[], configured: string): string | undefined {
  const embedding = models.filter(m => m.capabilities?.embedding);
  const wanted = configured.trim();
  if (wanted) {
    const hit = embedding.find(m => m.id === wanted || baseName(m.id) === baseName(wanted));
    if (hit) {
      return hit.id;
    }
  }
  const rank = (id: string) => {
    const i = RECOMMENDED_EMBEDDING_MODELS.findIndex(r => baseName(id) === r.id || baseName(id).startsWith(`${r.id}:`));
    return i < 0 ? RECOMMENDED_EMBEDDING_MODELS.length : i;
  };
  return [...embedding].sort((a, b) => rank(a.id) - rank(b.id))[0]?.id;
}
