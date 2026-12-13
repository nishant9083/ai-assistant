import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { CODEPILOT_VERSION } from '../../core/version';

suite('core: version', () => {
  test("is package.json's version, so the MCP client info and web user agent stay current", () => {
    const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf8')) as { version: string };
    assert.strictEqual(CODEPILOT_VERSION, manifest.version);
    assert.match(CODEPILOT_VERSION, /^\d+\.\d+\.\d+$/, 'the Marketplace accepts only major.minor.patch');
  });
});
