import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['demos/*/test/**/*.test.js', 'test/**/*.test.js'],
  },
});
