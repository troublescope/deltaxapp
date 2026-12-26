import { table, integer, text, index } from 'sdk/db';

export const dumpSessions = table(
  'dump_sessions',
  {
    id: text('id').primaryKey(),
    value: text('value').notNull(),
    expiresAt: integer('expires_at').notNull(),
  },
  (table) => ({ expiry: index('dump_sessions_expiry').on(table.expiresAt) }),
);
