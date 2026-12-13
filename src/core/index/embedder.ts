/**
 * Turns text into normalized vectors with the provider's embedding model: batched, with each
 * model's query / document format, and checks that every vector has the same dimensions.
 */
import { LLMProvider, ProviderError } from '../providers/types';
import { embeddingFormat, EmbeddingFormat } from './embeddingModels';

/** Inputs per request, and characters per request (local servers handle small batches best). */
export const BATCH_INPUTS = 16;
export const BATCH_CHARS = 24_000;

export interface EmbedItem {
  text: string;
  /** e.g. the file path, for models that take a title */
  title?: string;
}

/** Scale to length 1, so a dot product is the cosine similarity. */
export function normalize(v: ArrayLike<number>): Float32Array {
  let sum = 0;
  for (let i = 0; i < v.length; i++) {
    sum += v[i] * v[i];
  }
  const norm = Math.sqrt(sum) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) {
    out[i] = v[i] / norm;
  }
  return out;
}

/** Split into batches of at most BATCH_INPUTS inputs and about BATCH_CHARS characters. */
export function batches<T extends string>(inputs: T[]): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let chars = 0;
  for (const s of inputs) {
    if (cur.length && (cur.length >= BATCH_INPUTS || chars + s.length > BATCH_CHARS)) {
      out.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(s);
    chars += s.length;
  }
  if (cur.length) {
    out.push(cur);
  }
  return out;
}

export class Embedder {
  private readonly format: EmbeddingFormat;
  /** vector length, known after the first request */
  dimensions: number | undefined;

  constructor(
    private readonly provider: () => LLMProvider,
    readonly model: string
  ) {
    this.format = embeddingFormat(model);
  }

  private async run(inputs: string[], signal: AbortSignal, onBatch?: (done: number) => void): Promise<Float32Array[]> {
    const provider = this.provider();
    if (!provider.embed) {
      throw new ProviderError(`${provider.displayName} does not support embeddings.`, 'model');
    }
    const out: Float32Array[] = [];
    for (const batch of batches(inputs)) {
      if (signal.aborted) {
        throw new ProviderError('Request cancelled', 'aborted');
      }
      const vectors = await provider.embed({ model: this.model, input: batch }, signal);
      for (const v of vectors) {
        this.dimensions ??= v.length;
        if (v.length !== this.dimensions || v.length === 0) {
          throw new ProviderError(`${this.model} returned vectors of different lengths (${this.dimensions} and ${v.length}).`, 'model');
        }
        out.push(normalize(v));
      }
      onBatch?.(out.length);
    }
    return out;
  }

  /** Vectors for document chunks, in order. */
  embedDocuments(items: EmbedItem[], signal: AbortSignal, onBatch?: (done: number) => void): Promise<Float32Array[]> {
    return this.run(
      items.map(i => this.format.document(i.text, i.title)),
      signal,
      onBatch
    );
  }

  /** The vector for a search query. */
  async embedQuery(query: string, signal: AbortSignal): Promise<Float32Array> {
    return (await this.run([this.format.query(query)], signal))[0];
  }
}
