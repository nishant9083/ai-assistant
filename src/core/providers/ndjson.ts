/**
 * Parse a newline-delimited JSON byte stream. Network chunks may split a line or contain
 * several lines, so we buffer until a newline is seen.
 */
export async function* readNdjson<T = unknown>(body: ReadableStream<Uint8Array>): AsyncGenerator<T> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) {
          yield JSON.parse(line) as T;
        }
      }
    }
    buffer += decoder.decode();
    const rest = buffer.trim();
    if (rest) {
      yield JSON.parse(rest) as T;
    }
  } finally {
    reader.releaseLock();
  }
}
