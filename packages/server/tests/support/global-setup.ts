import type { TestProject } from 'vitest/node';
import { startPostgres } from '../../dev/postgres.ts';

declare module 'vitest' {
  interface ProvidedContext {
    /** URL of the maintenance database of the shared test cluster. */
    adminUrl: string;
  }
}

/** Runs one temporary PostgreSQL cluster for the whole test run. */
export default async function setup(project: TestProject) {
  const postgres = await startPostgres();
  project.provide('adminUrl', await postgres.ensureDatabase('postgres'));
  return () => postgres.stop();
}
