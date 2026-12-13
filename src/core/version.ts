// The extension's version, from package.json (bundled by webpack; resolved from out/ in unit tests).
// Outside rootDir, so required rather than imported.
const manifest = require('../../package.json') as { version: string };

export const CODEPILOT_VERSION: string = manifest.version;
