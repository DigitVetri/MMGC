import { defineProject } from 'vitest/config';
import { DB_GLOBAL_SETUP, TEST_ENV } from '../../../vitest.shared';

export default defineProject({
  test: {
    name: 'collection',
    environment: 'node',
    globalSetup: [DB_GLOBAL_SETUP],
    env: TEST_ENV,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
