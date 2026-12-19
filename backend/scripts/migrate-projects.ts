import { ProjectStore } from '../src/projects/store';

const store = new ProjectStore();
try {
  console.log('Migrated projects to SQLite:', store.migrateToSqlite());
  console.log('Original JSON snapshots retained. Restart Studio before editing.');
} finally { store.close(); }
