import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/**
 * I file d'integrazione condividono il database e il cron: si eseguono sempre in ordine di nome, così api.test.ts
 * (che prova la pulizia notturna sui suoi ospiti di gennaio) viene prima di audit.test.ts (che chiama il cron).
 */
class ByName extends BaseSequencer {
  async sort(files: TestSpecification[]) {
    return [...files].sort((a, b) => a.moduleId.localeCompare(b.moduleId));
  }
}

export default defineConfig({
  test: {
    sequence: { sequencer: ByName },
    projects: [
      { test: { name: 'unit', include: ['tests/*.test.ts', 'tests/worker/*.test.ts', 'tests/web/*.test.ts'] } },
      {
        test: {
          name: 'integration',
          include: ['tests/integration/*.test.ts'],
          globalSetup: ['tests/integration/server.ts'],
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
