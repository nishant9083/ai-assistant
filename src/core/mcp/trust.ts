import * as fs from 'fs';
import * as path from 'path';

/** Remembers which workspace MCP server definitions the user trusted (by fingerprint). */
export class McpTrustStore {
  private readonly file: string;
  private trusted: Set<string>;

  constructor(storageDir: string) {
    this.file = path.join(storageDir, 'mcp-trust.json');
    try {
      this.trusted = new Set(JSON.parse(fs.readFileSync(this.file, 'utf8')) as string[]);
    } catch {
      this.trusted = new Set();
    }
  }

  isTrusted(fp: string): boolean {
    return this.trusted.has(fp);
  }

  trust(fp: string): void {
    this.trusted.add(fp);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify([...this.trusted]));
    } catch {
      // best effort
    }
  }
}
