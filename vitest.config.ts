import path from 'node:path';
import { defineConfig, type Plugin } from 'vitest/config';

/**
 * App, driver and device files end with `module.exports = Class;` next to
 * `export default Class`, because Homey loads the compiled CommonJS. vitest
 * loads them as ES modules, where that assignment throws, so drop it in tests:
 * the default export already provides the class.
 */
const stripModuleExports: Plugin = {
  name: 'strip-module-exports',
  transform(code, id) {
    if (id.includes('/node_modules/') || !id.endsWith('.ts')) return null;
    if (!/^module\.exports = \w+;$/m.test(code)) return null;
    return { code: code.replace(/^module\.exports = \w+;$/m, ''), map: null };
  },
};

export default defineConfig({
  plugins: [stripModuleExports],
  resolve: {
    // `homey` only exists inside Homey's app runtime: tests use a stub (see the file)
    alias: { homey: path.join(__dirname, 'test/helpers/homey-stub.ts') }, // Vite provides __dirname here
  },
  test: {
    include: ['test/**/*.test.ts'],
  },
});
