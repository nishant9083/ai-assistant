/**
 * After a model download: which installed model it is, and what to use it for.
 */
import type { ModelPurpose } from '../protocol/webview';
import type { ModelCapabilities, ModelInfo } from '../providers/types';

/**
 * The installed id ("embeddinggemma" is listed as "embeddinggemma:latest") and its role: an
 * embedding model is used for the index whatever it was downloaded for — it can't chat.
 */
export function pulledModelRole(
  models: ModelInfo[],
  model: string,
  purpose: ModelPurpose,
  capabilities: (id: string) => ModelCapabilities | undefined
): { id: string; role: ModelPurpose } {
  const id = models.find(m => m.id === model || m.id === `${model}:latest`)?.id ?? model;
  return { id, role: capabilities(id)?.embedding ? 'embedding' : purpose };
}
