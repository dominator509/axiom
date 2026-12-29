import { describe, it, expect, beforeAll } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { Table } from 'drizzle-orm';
import * as schema from './schema/index.js';
import { nonTenantTables } from './rls-catalog.js';

/** Resolve a table's SQL name via the runtime symbol map. */
function tableName(table: any): string {
  return (table as any)[T.Name];
}

const migrationsDir = new URL('../migrations/', import.meta.url);
const migrationFiles = readdirSync(migrationsDir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
let sql = '';

// TS export name -> SQL table name
const TS_TO_SQL: Record<string, string> = {
  org: 'org',
  appUser: 'app_user',
  modelProfile: 'model_profile',
  consentRecord: 'consent_record',
  killSwitch: 'kill_switch',
  platformConnection: 'platform_connection',
  modelNetworkConfigs: 'model_network_configs',
  asset: 'asset',
  contentBundle: 'content_bundle',
  postTarget: 'post_target',
  relayCard: 'relay_card',
  relayCommand: 'relay_command',
  viralExemplar: 'viral_exemplar',
  postMetric: 'post_metric',
  job: 'job',
  idempotencyLedger: 'idempotency_ledger',
  apiIdempotency: 'api_idempotency',
  auditLog: 'audit_log',
  authUser: 'auth_user',
  authSession: 'auth_session',
  authAccount: 'auth_account',
  authVerification: 'auth_verification',
  orgSettings: 'org_settings',
  fanCrmContact: 'fan_crm_contact',
  fanTouchpoint: 'fan_touchpoint',
  customRequest: 'custom_request',
  linkbioProvider: 'linkbio_provider',
  linkbioClick: 'linkbio_click',
  shortLink: 'short_link',
  playbookScore: 'playbook_score',
  apiKey: 'api_key',
  assetVariant: 'asset_variant',
  prePostRun: 'pre_post_run',
  analyticsSnapshot: 'analytics_snapshot',
  viralRecipe: 'viral_recipe',
  viralEmbedding: 'viral_embedding',
  banditState: 'bandit_state',
  seoAeoRanking: 'seo_aeo_ranking',
  fanvueMetric: 'fanvue_metric',
  campaign: 'campaign',
  triggerRule: 'trigger_rule',
  linkbioAnalytics: 'linkbio_analytics',
  linkbioAttributionEvent: 'linkbio_attribution_event',
  linkbioCampaignCost: 'linkbio_campaign_cost',
  fanvueWebhookEvent: 'fanvue_webhook_event',
  fanvueChurnRescue: 'fanvue_churn_rescue',
  fanvueSubscriptionAttribution: 'fanvue_subscription_attribution',
  commentModerationRule: 'comment_moderation_rule',
  commentModerationAction: 'comment_moderation_action',
  relayBinding: 'relay_binding',
  agentPermission: 'agent_permission',
  crashReport: 'crash_report',
  mcpTokenRevocation: 'mcp_token_revocation',
  mcpCapabilityToken: 'mcp_capability_token',
  cascadeTemplate: 'cascade_template',
  variantExperiment: 'variant_experiment',
  variantExperimentAssignment: 'variant_experiment_assignment',
  scrapeRun: 'scrape_run',
  teamShift: 'team_shift',
  teamNote: 'team_note',
  mediaOperation: 'media_operation',
  playbookGuideline: 'playbook_guideline',
  modelUserAssignment: 'model_user_assignment',
  inboxReplyIntent: 'inbox_reply_intent',
  inboxReplyReview: 'inbox_reply_review',
  roleplayPersonaRevision: 'roleplay_persona_revision',
  roleplayMemoryTurn: 'roleplay_memory_turn',
  roleplayHandoff: 'roleplay_handoff',
  roleplayTurn: 'roleplay_turn',
  uiLocalePreference: 'ui_locale_preference',
  affiliateProgram: 'affiliate_program',
  affiliatePartner: 'affiliate_partner',
  affiliateCampaign: 'affiliate_campaign',
  affiliateAttributionEvent: 'affiliate_attribution_event',
  affiliateConversion: 'affiliate_conversion',
  affiliateCommissionEvent: 'affiliate_commission_event',
  affiliateHold: 'affiliate_hold',
  affiliatePayoutExport: 'affiliate_payout_export',
  affiliateAuditEvent: 'affiliate_audit_event',
  patreonCampaign: 'patreon_campaign',
  patreonMembership: 'patreon_membership',
  patreonPost: 'patreon_post',
  patreonSyncState: 'patreon_sync_state',
  patreonWebhookEvent: 'patreon_webhook_event',
  providerCacheControl: 'provider_cache_control',
  providerCacheObservation: 'provider_cache_observation',
  watermarkPolicy: 'watermark_policy',
};

/** Runtime symbol map (Table.Symbol is not in drizzle's public typings). */
const T = (Table as unknown as { Symbol: Record<string, symbol> }).Symbol;

function tsTables() {
  return Object.keys(TS_TO_SQL);
}

function sqlTableName(tsName: string) {
  return TS_TO_SQL[tsName];
}

/** Collapse all whitespace runs to single spaces (the .sql pads columns). */
function norm(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

beforeAll(() => {
  sql = migrationFiles.map((f) => readFileSync(new URL(f, migrationsDir), 'utf8')).join('\n');
});

describe('migration assets (0000_initial.sql + 0001_model_network_configs.sql)', () => {
  it('has at least one migration file', () => {
    expect(migrationFiles.length).toBeGreaterThan(0);
  });

  it('exists and is non-empty', () => {
    expect(sql.length).toBeGreaterThan(1000);
  });

  it('keeps historical wrappers while the runner owns the outer transaction', () => {
    expect(sql).toContain('BEGIN;');
    expect(sql).toContain('COMMIT;');
    const runner = readFileSync(new URL('../../../scripts/migrate.sh', import.meta.url), 'utf8');
    expect(runner).toContain('--single-transaction');
    expect(runner).toContain('stream_migration_without_transaction_control');
    expect(runner).toContain('TO axiom_app;');
    expect(runner).toContain("TO axiom_app'");
    // Database selection must be an option, not a positional argument before
    // -c: native Windows psql otherwise silently ignores the ledger query.
    const commands = runner.replace(/\\\r?\n/g, ' ').split(/\r?\n/)
      .filter((line) => !/^\s*#/.test(line) && /(?:^|[|]|\$\()\s*psql\s/.test(line));
    const hasDatabaseOption = (line: string) => /\bpsql\b(?:(?!\s-c(?:\s|$)).)*\s-d\s+"\$MIGRATOR_DATABASE_URL"(?=\s|$)/.test(line);
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) expect(hasDatabaseOption(command), command).toBe(true);
    expect(hasDatabaseOption('psql "$MIGRATOR_DATABASE_URL" -c "SELECT 1"')).toBe(false);
    expect(hasDatabaseOption('psql -c "SELECT 1" -d "$MIGRATOR_DATABASE_URL"')).toBe(false);
    expect(hasDatabaseOption('psql -d "$MIGRATOR_DATABASE_URL" -c "SELECT 1"')).toBe(true);
  });

  it('reclaims stale worker leases before selecting the next job', () => {
    expect(sql).toContain("state = 'running'");
    expect(sql).toContain("locked_at < now() - INTERVAL '15 minutes'");
    expect(sql).toContain('worker lease expired before completion');
    expect(sql).toContain(
      "state = CASE WHEN attempts + 1 >= max_attempts THEN 'dead' ELSE 'ready' END",
    );
  });

  it('dead-letters stale jobs that may have an unknown external side effect', () => {
    expect(sql).toContain("kind IN ('publish.target', 'relay.card')");
    expect(sql).toContain('external-side-effect-unknown: worker lease expired before completion');
  });

  it('confines public SFW reply jobs to their model egress runner and dead-letters stale sends', () => {
    expect(sql).toContain("WHEN 'public.sfw.reply' THEN (");
    expect(sql).toContain("c.id::text = p_job.payload->>'connectionId'");
    expect(sql).toContain("'fanvue.analytics.sync', 'public.sfw.reply'");
    expect(sql).toContain("WHEN j.kind IN ('publish.target', 'public.sfw.reply') THEN 'dead'");
    expect(sql).toContain("kind NOT IN ('publish.target', 'metrics.poll', 'scrape.run', 'fanvue.analytics.sync', 'public.sfw.reply')");
    expect(sql).toContain("WHEN kind IN ('publish.target', 'relay.card', 'public.sfw.reply') THEN 'dead'");
  });

  it('stores the model-scoped private community invite used by the public SFW funnel', () => {
    expect(sql).toContain('public_community_invite_url TEXT');
    expect(schema.modelProfile.publicCommunityInviteUrl).toBeDefined();
  });

  it('adds encrypted provider credentials and idempotent normalized linkbio analytics', () => {
    expect(sql).toContain('credentials_enc BYTEA');
    expect(sql).toContain('credentials_nonce BYTEA');
    // The provider kind check already exists in 0002; do not add a duplicate.
    expect(sql).toContain("kind IN ('native','fanlynks','linktree','beacons')");
    expect(sql).toContain('external_event_id TEXT');
    expect(sql).toContain('visits INTEGER NOT NULL DEFAULT 0');
    expect(sql).toContain('unique_visitors INTEGER NOT NULL DEFAULT 0');
    expect(sql).toContain('clicks INTEGER NOT NULL DEFAULT 0');
    expect(sql).toContain('conversions INTEGER NOT NULL DEFAULT 0');
    expect(sql).toContain('ON linkbio_analytics (provider_id, external_event_id)');
  });

  it('enforces the viral exemplar identity used by the worker upsert', () => {
    expect(sql).toContain('viral_exemplar_identity');
    expect(sql).toContain('UNIQUE (org_id, model_id, bundle_id, platform)');
    expect(sql).toContain('deduplicate before applying 0022');
  });

  it('serializes concurrent pending relay-card dispatch markers', () => {
    expect(sql).toContain('relay_card_pending_dispatch_unique');
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS relay_card_pending_dispatch_unique');
    expect(sql).toContain('ON relay_card (org_id, bundle_id, channel, external_ref)');
    expect(sql).toContain("WHERE state = 'pending';");
    expect(sql).toContain('deduplicate before applying 0023');
  });

  it('makes the stored-vs-dispatched relay-card lifecycle explicit', () => {
    expect(sql).toContain('relay_card_state_allowed');
    expect(sql).toContain("state NOT IN ('stored', 'pending', 'sent', 'failed', 'unknown')");
    expect(sql).toContain("CHECK (state IN ('stored', 'pending', 'sent', 'failed', 'unknown'))");
    expect(sql).toContain('stored means no external dispatch was attempted');
  });

  it('keeps durable scraper state aligned with partial result projection', () => {
    expect(sql).toContain('scrape_run_state_check');
    expect(sql).toContain("CHECK (state IN ('queued', 'running', 'completed', 'partial', 'failed'))");
  });

  it('adds bounded Fanvue analytics projections and idempotent touchpoint events', () => {
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS subscriber_events_new INTEGER NOT NULL DEFAULT 0');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS subscriber_events_cancelled INTEGER NOT NULL DEFAULT 0');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS unread_messages INTEGER NOT NULL DEFAULT 0');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS top_spender_count INTEGER NOT NULL DEFAULT 0');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS external_event_id TEXT');
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS fan_touchpoint_external_event_unique');
    expect(sql).not.toContain('raw_provider_payload');
  });

  it('locks the trusted cross-org egress resolver to the runtime and migrator roles', () => {
    expect(sql).toContain('CREATE OR REPLACE FUNCTION load_model_network_configs()');
    expect(sql).toContain('RETURNS SETOF public.model_network_configs');
    expect(sql).toContain('SECURITY DEFINER');
    expect(sql).toContain('REVOKE ALL ON FUNCTION load_model_network_configs() FROM PUBLIC;');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION load_model_network_configs() TO axiom_app;');
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION load_model_network_configs() TO axiom_migrator;',
    );
  });

  it('enables the required extensions', () => {
    expect(sql).toContain('CREATE EXTENSION IF NOT EXISTS "pgcrypto";');
    expect(sql).toContain('CREATE EXTENSION IF NOT EXISTS "vector";');
  });

  it('defines the application roles', () => {
    expect(sql).toContain("rolname = 'axiom_app'");
    expect(sql).toContain("rolname = 'axiom_migrator'");
    expect(sql).toContain('CREATE ROLE axiom_app');
    expect(sql).toContain('CREATE ROLE axiom_migrator');
  });

  it('creates every table that the drizzle schema defines', () => {
    for (const tsName of tsTables()) {
      const table = (schema as unknown as Record<string, any>)[tsName];
      expect(tableName(table)).toBe(sqlTableName(tsName));
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${sqlTableName(tsName)} (`);
    }
  });

  it('covers exactly the schema tables (no extra CREATE TABLE statements)', () => {
    const createTableMatches = sql.match(/CREATE TABLE IF NOT EXISTS (\w+) \(/g) ?? [];
    expect(createTableMatches).toHaveLength(tsTables().length);
  });

  it('matches key columns per table', () => {
    const expectations: Array<[string, string[]]> = [
      [
        'org',
        [
          'id UUID PRIMARY KEY DEFAULT gen_random_uuid()',
          'slug TEXT NOT NULL UNIQUE',
          "settings JSONB DEFAULT '{}'::jsonb",
          'is_active BOOLEAN NOT NULL DEFAULT true',
        ],
      ],
      [
        'app_user',
        [
          'org_id UUID NOT NULL REFERENCES org(id)',
          'email TEXT NOT NULL UNIQUE',
          "role TEXT NOT NULL DEFAULT 'operator'",
        ],
      ],
      ['model_profile', ['handle TEXT NOT NULL', 'bio TEXT']],
      [
        'mcp_token_revocation',
        [
          'token_id TEXT PRIMARY KEY',
          'revoked_at TIMESTAMPTZ NOT NULL',
          'expires_at TIMESTAMPTZ NOT NULL',
        ],
      ],
      [
        'mcp_capability_token',
        [
          'token_id TEXT PRIMARY KEY',
          'org_id UUID NOT NULL REFERENCES org(id) ON DELETE CASCADE',
          'permission_id UUID NOT NULL REFERENCES agent_permission(id) ON DELETE CASCADE',
          'model_id UUID NOT NULL REFERENCES model_profile(id) ON DELETE CASCADE',
          'expires_at TIMESTAMPTZ NOT NULL',
          'revoked_at TIMESTAMPTZ',
        ],
      ],
      [
        'cascade_template',
        [
          'org_id UUID NOT NULL REFERENCES org(id) ON DELETE CASCADE',
          'model_id UUID NOT NULL REFERENCES model_profile(id) ON DELETE CASCADE',
          'name TEXT NOT NULL',
          'steps JSONB NOT NULL DEFAULT',
          'enabled BOOLEAN NOT NULL DEFAULT true',
        ],
      ],
      [
        'consent_record',
        [
          'model_id UUID NOT NULL REFERENCES model_profile(id)',
          'org_id uuid',
          'granted BOOLEAN NOT NULL',
          'expires_at TIMESTAMPTZ',
          'subject_ref text NOT NULL DEFAULT',
          "doc_kind text NOT NULL DEFAULT 'platform_consent'",
          'CHECK (doc_kind IN',
          'sha256 bytea',
          'valid_from date NOT NULL DEFAULT CURRENT_DATE',
          'consent_record_org_id_fkey',
          'WITH CHECK (org_id = current_setting',
        ],
      ],
      [
        'platform_connection',
        [
          'enc_token BYTEA NOT NULL',
          'enc_nonce BYTEA NOT NULL',
          'dek_id TEXT NOT NULL',
          "status TEXT NOT NULL DEFAULT 'active'",
        ],
      ],
      [
        'model_network_configs',
        [
          "egress_mode TEXT NOT NULL DEFAULT 'direct'",
          'CHECK (egress_mode IN',
          'enc_creds BYTEA',
          'expected_egress_ip TEXT',
          'failover_proxy_addrs TEXT[]',
          'UNIQUE (model_id)',
        ],
      ],
      [
        'asset',
        [
          'file_size INTEGER NOT NULL',
          'storage_key TEXT NOT NULL',
          'width INTEGER',
          'sha256 bytea',
          'SET NOT NULL',
          'UNIQUE (org_id, sha256)',
        ],
      ],
      [
        'content_bundle',
        [
          'asset_id UUID REFERENCES asset(id)',
          'generation_recipe JSONB',
          'tos_report JSONB',
          "state TEXT NOT NULL DEFAULT 'generated'",
        ],
      ],
      [
        'post_target',
        [
          'bundle_id UUID NOT NULL REFERENCES content_bundle(id)',
          'connection_id UUID REFERENCES platform_connection(id)',
          "state TEXT NOT NULL DEFAULT 'pending'",
          'idem_key SET NOT NULL',
          'UNIQUE (org_id, idem_key)',
        ],
      ],
      [
        'relay_card',
        [
          'title TEXT NOT NULL',
          'priority INTEGER NOT NULL DEFAULT 0',
          'bundle_id uuid REFERENCES content_bundle(id)',
          'channel text',
          'external_ref text',
          "state text NOT NULL DEFAULT 'sent'",
        ],
      ],
      [
        'relay_command',
        ['card_id UUID NOT NULL REFERENCES relay_card(id)', 'trigger TEXT NOT NULL'],
      ],
      [
        'viral_exemplar',
        [
          'model_id UUID NOT NULL REFERENCES model_profile(id)',
          'features jsonb NOT NULL DEFAULT',
          'perf_score double precision NOT NULL DEFAULT 0',
          "label text NOT NULL DEFAULT 'baseline'",
          'embedding vector(768) NOT NULL',
        ],
      ],
      [
        'post_metric',
        [
          'post_target_id UUID NOT NULL REFERENCES post_target(id)',
          'engagement_rate DOUBLE PRECISION NOT NULL DEFAULT 0',
        ],
      ],
      [
        'job',
        [
          'queue TEXT NOT NULL',
          'attempts INTEGER NOT NULL DEFAULT 0',
          'max_attempts INTEGER NOT NULL DEFAULT 3',
        ],
      ],
      [
        'idempotency_ledger',
        ['idem_key TEXT NOT NULL UNIQUE', 'locked BOOLEAN NOT NULL DEFAULT false'],
      ],
      [
        'api_idempotency',
        [
          'method text NOT NULL',
          'route text NOT NULL',
          'idem_key text NOT NULL',
          "ADD COLUMN IF NOT EXISTS state text NOT NULL DEFAULT 'completed'",
          "ADD COLUMN IF NOT EXISTS request_hash text NOT NULL DEFAULT ''",
          'ADD COLUMN IF NOT EXISTS owner_token uuid',
          'ALTER COLUMN status DROP NOT NULL',
          'ALTER COLUMN response_body DROP NOT NULL',
          'expires_at timestamp(3) with time zone NOT NULL',
          'UNIQUE (org_id, method, route, idem_key)',
          'api_idempotency_state_check',
        ],
      ],
      [
        'audit_log',
        ['actor_ref TEXT NOT NULL', 'prev_hash BYTEA NOT NULL', 'row_hash BYTEA NOT NULL'],
      ],
      [
        'auth_user',
        [
          'id TEXT PRIMARY KEY',
          'email TEXT NOT NULL UNIQUE',
          'org_id UUID REFERENCES org(id)',
          "role TEXT NOT NULL DEFAULT 'operator'",
        ],
      ],
      [
        'auth_session',
        [
          'user_id TEXT NOT NULL REFERENCES auth_user(id)',
          'token TEXT NOT NULL UNIQUE',
          'expires_at TIMESTAMPTZ NOT NULL',
        ],
      ],
      [
        'auth_account',
        ['user_id TEXT NOT NULL REFERENCES auth_user(id)', 'provider_id TEXT NOT NULL'],
      ],
      ['auth_verification', ['identifier TEXT NOT NULL', 'expires_at TIMESTAMPTZ NOT NULL']],
      [
        'org_settings',
        [
          'org_id UUID PRIMARY KEY REFERENCES org(id)',
          'publishing_enabled BOOLEAN NOT NULL DEFAULT true',
        ],
      ],
      [
        'fan_crm_contact',
        [
          'model_id UUID NOT NULL REFERENCES model_profile(id)',
          "tier TEXT NOT NULL DEFAULT 'new'",
          'lifetime_value_usd NUMERIC(12,2) NOT NULL DEFAULT 0',
        ],
      ],
      [
        'fan_touchpoint',
        [
          'fan_id UUID NOT NULL REFERENCES fan_crm_contact(id)',
          "direction TEXT NOT NULL DEFAULT 'inbound'",
        ],
      ],
      [
        'custom_request',
        [
          'model_id UUID NOT NULL REFERENCES model_profile(id)',
          "status TEXT NOT NULL DEFAULT 'pending'",
        ],
      ],
      ['linkbio_provider', ['kind TEXT NOT NULL', 'enabled BOOLEAN NOT NULL DEFAULT true']],
      [
        'linkbio_click',
        ['provider_id UUID NOT NULL REFERENCES linkbio_provider(id)', 'target TEXT NOT NULL'],
      ],
      [
        'short_link',
        ['slug TEXT NOT NULL', 'target_url TEXT NOT NULL', 'clicks INTEGER NOT NULL DEFAULT 0'],
      ],
      ['playbook_score', ['score INTEGER NOT NULL', 'components JSONB NOT NULL DEFAULT']],
      [
        'api_key',
        [
          'org_id UUID NOT NULL REFERENCES org(id) ON DELETE CASCADE',
          'key_hash TEXT NOT NULL',
          "scopes JSONB NOT NULL DEFAULT '[]'::jsonb",
        ],
      ],
      [
        'asset_variant',
        [
          'asset_id UUID NOT NULL REFERENCES asset(id) ON DELETE CASCADE',
          "variant_type TEXT NOT NULL DEFAULT 'crop'",
          'storage_key TEXT NOT NULL',
        ],
      ],
      [
        'pre_post_run',
        [
          'model_id UUID NOT NULL REFERENCES model_profile(id) ON DELETE CASCADE',
          "status TEXT NOT NULL DEFAULT 'pending'",
          'script TEXT NOT NULL',
        ],
      ],
      [
        'analytics_snapshot',
        [
          'model_id UUID NOT NULL REFERENCES model_profile(id) ON DELETE CASCADE',
          'platform TEXT NOT NULL',
          'followers BIGINT NOT NULL DEFAULT 0',
        ],
      ],
      [
        'viral_recipe',
        [
          'model_id UUID NOT NULL REFERENCES model_profile(id) ON DELETE CASCADE',
          "label TEXT NOT NULL DEFAULT 'baseline'",
          'perf_score DOUBLE PRECISION NOT NULL DEFAULT 0',
        ],
      ],
      [
        'viral_embedding',
        [
          'recipe_id UUID NOT NULL REFERENCES viral_recipe(id) ON DELETE CASCADE',
          'embedding   vector(768) NOT NULL',
        ],
      ],
      [
        'bandit_state',
        [
          'model_id UUID NOT NULL REFERENCES model_profile(id) ON DELETE CASCADE',
          'alpha DOUBLE PRECISION NOT NULL DEFAULT 1',
          'UNIQUE (model_id, platform, context, arm)',
        ],
      ],
      [
        'seo_aeo_ranking',
        [
          'model_id UUID NOT NULL REFERENCES model_profile(id) ON DELETE CASCADE',
          'keyword TEXT NOT NULL',
          'position INTEGER',
        ],
      ],
      [
        'fanvue_metric',
        [
          'model_id UUID NOT NULL REFERENCES model_profile(id) ON DELETE CASCADE',
          'subscribers INTEGER NOT NULL DEFAULT 0',
          'earnings_usd NUMERIC(12,2) NOT NULL DEFAULT 0',
        ],
      ],
      [
        'campaign',
        [
          'model_id UUID NOT NULL REFERENCES model_profile(id) ON DELETE CASCADE',
          "status TEXT NOT NULL DEFAULT 'draft'",
          'kpi JSONB NOT NULL DEFAULT',
        ],
      ],
      [
        'trigger_rule',
        [
          'model_id UUID NOT NULL REFERENCES model_profile(id) ON DELETE CASCADE',
          'condition JSONB NOT NULL DEFAULT',
        ],
      ],
      [
        'linkbio_analytics',
        [
          'provider_id UUID REFERENCES linkbio_provider(id) ON DELETE SET NULL',
          "kind TEXT NOT NULL DEFAULT 'click'",
        ],
      ],
      [
        'relay_binding',
        [
          'model_id UUID NOT NULL REFERENCES model_profile(id) ON DELETE CASCADE',
          'channel TEXT NOT NULL',
          'UNIQUE (model_id, channel)',
        ],
      ],
      [
        'kill_switch',
        [
          'scope text NOT NULL DEFAULT',
          "action text NOT NULL CHECK (action IN ('enable','disable'))",
          'actor_ref text NOT NULL',
          'model_id uuid REFERENCES model_profile(id) ON DELETE CASCADE',
        ],
      ],
      [
        'agent_permission',
        [
          'agent_ref TEXT NOT NULL',
          "tier TEXT NOT NULL DEFAULT 'read'",
          'can_publish BOOLEAN NOT NULL DEFAULT false',
          'UNIQUE (agent_ref, model_id)',
        ],
      ],
      [
        'team_shift',
        [
          'ADD COLUMN IF NOT EXISTS assignee_type TEXT NOT NULL DEFAULT',
          'ADD COLUMN IF NOT EXISTS assignee_agent_ref TEXT',
          'ALTER COLUMN assignee_user_id DROP NOT NULL',
          'team_shift_actor_shape',
          "assignee_type IN ('human', 'llm')",
          'idx_team_shift_actor',
        ],
      ],
      [
        'roleplay_persona_revision',
        [
          'org_id UUID NOT NULL REFERENCES org(id) ON DELETE CASCADE',
          'model_id UUID NOT NULL REFERENCES model_profile(id) ON DELETE CASCADE',
          'source TEXT NOT NULL',
          'revision INTEGER NOT NULL',
          'content TEXT NOT NULL',
          'roleplay_persona_scope_revision',
        ],
      ],
      [
        'roleplay_memory_turn',
        [
          'conversation_key TEXT NOT NULL',
          'sequence INTEGER NOT NULL',
          "role TEXT NOT NULL CHECK (role IN ('user', 'assistant'))",
          "speaker_type TEXT NOT NULL CHECK (speaker_type IN ('human', 'llm'))",
          'content TEXT NOT NULL',
          'roleplay_memory_scope_sequence',
        ],
      ],
      [
        'roleplay_handoff',
        [
          'conversation_key TEXT NOT NULL',
          "actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'llm'))",
          'actor_ref TEXT NOT NULL',
          'shift_id UUID NOT NULL REFERENCES team_shift(id)',
          'payload JSONB NOT NULL',
          'roleplay_handoff_scope_conversation',
        ],
      ],
      [
        'uiLocalePreference',
        [
          'org_id uuid NOT NULL REFERENCES org(id) ON DELETE CASCADE',
          'user_id text REFERENCES auth_user(id) ON DELETE CASCADE',
          'scope text NOT NULL',
          'locale text NOT NULL',
          'ui_locale_preference_locale_supported',
        ],
      ],
    ];
    for (const [tsName, fragments] of expectations) {
      const tableSql = sqlTableName(tsName);
      for (const fragment of fragments) {
        // The .sql uses padded column alignment; normalize whitespace so
        // single-spaced fragments match verbatim content.
        expect(norm(sql), `expected ${tableSql} to contain: ${fragment}`).toContain(norm(fragment));
      }
    }
  });

  it('defines one org_isolation RLS policy per table (ENABLE + FORCE + POLICY)', () => {
    // Auth identity tables are cross-tenant (session lookup happens before org
    // context exists) — excluded from the RLS sweep. All other tables are
    // org-scoped and must be RLS-protected (LBI-02).
    const nonTenant = nonTenantTables;
    // 0000/0001 emit literal ALTER statements; 0002 emits the same statements
    // through a DO block with format('...', t) — both patterns are valid.
    const doBlockTables = new Set([
      'org_settings',
      'fan_crm_contact',
      'fan_touchpoint',
      'custom_request',
      'linkbio_provider',
      'linkbio_click',
      'short_link',
      'playbook_score',
    ]);
    for (const tsName of tsTables()) {
      const tableSql = sqlTableName(tsName);
      if (nonTenant.has(tableSql)) continue;
      if (doBlockTables.has(tableSql)) {
        // DO-block form: table listed in the array + format() emits the policy
        // (last array element has no trailing comma, so match both forms)
        expect(sql).toMatch(new RegExp(`'${tableSql}'\\s*[,\\]]`));
        expect(sql).toContain(`ALTER TABLE %I ENABLE ROW LEVEL SECURITY`);
        expect(sql).toContain(`ALTER TABLE %I FORCE ROW LEVEL SECURITY`);
        expect(sql).toContain(`CREATE POLICY org_isolation ON %I`);
        continue;
      }
      expect(sql).toContain(`ALTER TABLE ${tableSql} ENABLE ROW LEVEL SECURITY;`);
      expect(sql).toContain(`ALTER TABLE ${tableSql} FORCE ROW LEVEL SECURITY;`);
      expect(sql).toContain(`CREATE POLICY org_isolation ON ${tableSql}`);
    }
  });

  it('applies tenant isolation to consent_record via model_profile', () => {
    expect(sql).toContain('USING (model_id IN (');
    expect(sql).toContain("WHERE org_id = current_setting('app.current_org_id')::uuid");
  });

  it('applies tenant isolation to post_metric via post_target -> content_bundle', () => {
    expect(sql).toContain('USING (post_target_id IN (');
    expect(sql).toContain('JOIN content_bundle cb ON pt.bundle_id = cb.id');
  });

  it('persists bounded, tenant-scoped Fanvue subscription attribution for later payment joins', () => {
    expect(sql).toContain('ALTER TABLE linkbio_attribution_event');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS fanvue_connection_id UUID');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS fanvue_subscription_id TEXT');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS fanvue_subscription_attribution');
    expect(sql).toContain('UNIQUE (connection_id, subscription_id)');
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS fanvue_subscription_attribution_scope');
    expect(sql).toContain('ALTER TABLE fanvue_subscription_attribution ENABLE ROW LEVEL SECURITY;');
    expect(sql).toContain('ALTER TABLE fanvue_subscription_attribution FORCE ROW LEVEL SECURITY;');
    expect(sql).toContain('CREATE POLICY org_isolation ON fanvue_subscription_attribution');
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE ON fanvue_subscription_attribution TO axiom_app, axiom;');
  });

  it('creates indexes for the hot query paths', () => {
    const indexStatements = sql.match(/CREATE INDEX IF NOT EXISTS /g) ?? [];
    // 15 tables in 0000 (org_id + key lookup) + 1 in 0001 (org_id) +
    // 5 in 0002 (fan/fan_touchpoint/custom_request/linkbio_click/playbook) +
    // 4 in 0003 (viral_exemplar embedding/model_id/label/org_id re-created) +
    // Includes the durable MCP revocation and capability-registry indexes,
    // the seven platform affiliate lookup indexes, link attribution, and four
    // Fanvue lifecycle/link-in-bio cost indexes in 0069, comment moderation
    // indexes in 0070, subscription attribution indexes in 0071, and
    // normalized link-in-bio analytics indexes in 0075 and cache telemetry in 0080.
    expect(indexStatements).toHaveLength(116);
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_org_slug ON org(slug);');
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_job_queue_state ON job(queue, state);');
    expect(sql).toContain(
      "CREATE INDEX IF NOT EXISTS job_pick ON job (state, run_after) WHERE state = 'ready';",
    );
    expect(sql).toContain(
      'CREATE INDEX IF NOT EXISTS idx_viral_exemplar_embedding ON viral_exemplar',
    );
    expect(sql).toContain('USING hnsw (embedding vector_cosine_ops)');
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_audit_log_ts ON audit_log(ts DESC);');
    expect(sql).toContain(
      'CREATE INDEX IF NOT EXISTS idx_model_network_configs_org_id ON model_network_configs(org_id);',
    );
    expect(sql).toContain('idx_provider_cache_control_org_model');
    expect(sql).toContain('idx_provider_cache_observation_org_model_day');
    expect(sql).toContain('idx_watermark_policy_org_model');
  });

  it('stores provider-reported cache observations under forced tenant and model isolation', () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS provider_cache_observation');
    expect(norm(sql)).toContain('UNIQUE (org_id, model_id, provider, observed_on)');
    expect(norm(sql)).toContain('FOREIGN KEY (org_id, model_id) REFERENCES model_profile (org_id, id)');
    expect(sql).toContain('ALTER TABLE provider_cache_observation ENABLE ROW LEVEL SECURITY;');
    expect(sql).toContain('ALTER TABLE provider_cache_observation FORCE ROW LEVEL SECURITY;');
    expect(sql).toContain('WITH CHECK (org_id = current_setting');
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON provider_cache_observation TO axiom_app;');
    expect(sql).not.toContain('raw_provider_payload');
  });

  it('defines the model-scoped watermark policy table with forced RLS and bounded checks', () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS watermark_policy');
    expect(norm(sql)).toContain('FOREIGN KEY (org_id, model_id) REFERENCES model_profile (org_id, id)');
    expect(norm(sql)).toContain(
      "CHECK (position IN ('top-left', 'top-right', 'bottom-left', 'bottom-right', 'center'))",
    );
    expect(norm(sql)).toContain('CHECK (opacity >= 0 AND opacity <= 100)');
    expect(norm(sql)).toContain('CHECK (scale >= 5 AND scale <= 100)');
    expect(sql).toContain('ALTER TABLE watermark_policy ENABLE ROW LEVEL SECURITY;');
    expect(sql).toContain('ALTER TABLE watermark_policy FORCE ROW LEVEL SECURITY;');
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON watermark_policy TO axiom_app;');
  });

  it('grants least-privilege privileges to axiom_app and full rights to axiom_migrator', () => {
    expect(sql).toContain('GRANT USAGE ON SCHEMA public TO axiom_app;');
    expect(sql).toContain(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO axiom_app;',
    );
    expect(sql).toContain('GRANT ALL ON SCHEMA public TO axiom_migrator;');
    expect(sql).toContain('GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO axiom_migrator;');
    expect(sql).toContain('ALTER DEFAULT PRIVILEGES FOR ROLE axiom_migrator IN SCHEMA public');
    expect(sql).toContain('REVOKE CREATE ON SCHEMA public FROM PUBLIC;');
    for (const signature of [
      'claim_job(text)',
      'resolve_relay_card(uuid)',
      'resolve_model_org(uuid)',
    ]) {
      expect(sql).toContain(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC;`);
      expect(sql).toContain(`GRANT EXECUTE ON FUNCTION ${signature} TO axiom_app;`);
    }
  });

  it('seeds the genesis org and audit-log chain head', () => {
    expect(sql).toContain("'Placeholder Org'");
    expect(sql).toContain("'placeholder'");
    expect(sql).toContain("'00000000-0000-0000-0000-000000000000'");
    expect(sql).toContain("action = 'genesis'");
    expect(sql).toContain("sha256('genesis'::bytea)");
    expect(sql).toContain(
      "decode('0000000000000000000000000000000000000000000000000000000000000000', 'hex')",
    );
  });

  it('job attempts columns are INTEGER in SQL and aligned in the drizzle schema', () => {
    // Migration truth: INTEGER NOT NULL DEFAULT 0 / 3. The drizzle schema
    // (job.ts) is aligned with integer('attempts').default(0) — no drift.
    expect(sql).toContain('attempts       INTEGER     NOT NULL DEFAULT 0');
    expect(sql).toContain('max_attempts   INTEGER     NOT NULL DEFAULT 3');
  });
});
