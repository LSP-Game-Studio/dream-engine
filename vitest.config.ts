import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // 测试与源码同目录
    include: ['packages/*/src/**/*.test.ts', 'tools/*/src/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20_000,
  },
});
