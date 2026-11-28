import { defineProject } from 'vitest/config';
import { DB_GLOBAL_SETUP, TEST_ENV } from '../../../vitest.shared';

export default defineProject({
  test: {
    name: 'customers',
    environment: 'node',
    globalSetup: [DB_GLOBAL_SETUP],
    env: TEST_ENV,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
