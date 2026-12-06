import { pgTable, uuid, text, timestamp, jsonb, foreignKey } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { org } from './org.js';
import { authUser } from './auth_user.js';

export const apiKey = pgTable('api_key', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id')
    .notNull()
    .references(() => org.id, { onDelete: 'cascade' }),
  subjectUserId: text('subject_user_id'),
  name: text('name').notNull(),
  keyPrefix: text('key_prefix').notNull(),
  keyHash: text('key_hash').notNull(),
  scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [foreignKey({ name: 'api_key_subject_org_fk', columns: [table.orgId, table.subjectUserId], foreignColumns: [authUser.orgId, authUser.id] }).onDelete('cascade')]);

export const apiKeyRelations = relations(apiKey, ({ one }) => ({
  org: one(org, {
    fields: [apiKey.orgId],
    references: [org.id],
  }),
}));
