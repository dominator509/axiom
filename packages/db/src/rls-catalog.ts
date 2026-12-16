import { is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import * as schema from './schema/index.js';

// Existing, reviewed exceptions: authentication precedes tenant resolution;
// capability revocation is global; affiliate acquisition belongs to the platform.
// Do not add tenant tables here to make a failing catalog check pass.
export const nonTenantTables = new Set([
  'auth_user', 'auth_session', 'auth_account', 'auth_verification',
  'mcp_token_revocation',
  'affiliate_program', 'affiliate_partner', 'affiliate_campaign',
  'affiliate_attribution_event', 'affiliate_conversion', 'affiliate_commission_event',
  'affiliate_hold', 'affiliate_payout_export', 'affiliate_audit_event',
]);

export const tenantTableNames = Object.values(schema)
  .filter(table => is(table, PgTable))
  .map(table => getTableConfig(table as PgTable).name)
  .filter(name => !nonTenantTables.has(name))
  .sort();

// This checks the effective catalog as the CURRENT role, not SQL source counts.
// Additional permissive policies combine with OR and can bypass org_isolation.
// Additional restrictive policies are allowed; their semantics still need tests.
//
// ui_locale_preference additionally requires the exact INSERT-only RESTRICTIVE
// self-write policy composition from migration 0077, verified structurally from
// the deparsed catalog expression. The catalog read runs with a pg_catalog-only
// search path (set by the caller wrapper) so a user-defined function/operator
// lookalike deparses schema-qualified and is rejected by the recognizer.
export const rlsCatalogSql = `
WITH expected AS (
  SELECT jsonb_array_elements_text($1::jsonb) AS table_name
), role_state AS (
  SELECT NOT rolsuper AND NOT rolbypassrls AND NOT EXISTS (
    SELECT 1 FROM pg_roles elevated WHERE (elevated.rolsuper OR elevated.rolbypassrls)
      AND pg_has_role(current_user, elevated.oid, 'MEMBER')
  ) AS safe
  FROM pg_roles WHERE rolname = current_user
), catalog AS (
  SELECT e.table_name, c.oid, c.relowner, c.relrowsecurity, c.relforcerowsecurity,
    c.relkind, p.polcmd, p.polpermissive, p.polqual, p.polroles,
    sp.polcmd AS locale_polcmd, sp.polpermissive AS locale_polpermissive,
    CASE WHEN sp.oid IS NULL THEN NULL
      ELSE (0 = ANY(sp.polroles) OR EXISTS (
        SELECT 1 FROM unnest(sp.polroles) role_id
        WHERE role_id <> 0 AND pg_has_role(current_user, role_id, 'USAGE')
      )) END AS locale_applies,
    CASE WHEN sp.oid IS NULL THEN NULL ELSE sp.polqual IS NULL END AS locale_qual_absent,
    pg_get_expr(sp.polwithcheck, sp.polrelid, false) AS locale_withcheck
  FROM expected e
  LEFT JOIN pg_namespace n ON n.nspname = 'public'
  LEFT JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = e.table_name
  LEFT JOIN pg_policy p ON p.polrelid = c.oid AND p.polname = 'org_isolation'
  LEFT JOIN pg_policy sp ON e.table_name = 'ui_locale_preference'
    AND sp.polrelid = c.oid AND sp.polname = 'ui_locale_preference_user_self_write'
)
SELECT table_name,
  coalesce((SELECT safe FROM role_state), false) AS runtime_role_safe,
  coalesce(oid IS NOT NULL AND relkind IN ('r','p') AND relrowsecurity
    AND relforcerowsecurity AND polcmd = '*' AND polpermissive AND polqual IS NOT NULL
    AND (0 = ANY(polroles) OR EXISTS (
      SELECT 1 FROM unnest(polroles) role_id
      WHERE role_id <> 0 AND pg_has_role(current_user, role_id, 'USAGE')
    ))
    AND NOT pg_has_role(current_user, relowner, 'MEMBER')
    AND NOT EXISTS (
      SELECT 1 FROM pg_policy extra
      WHERE extra.polrelid = catalog.oid AND extra.polname <> 'org_isolation'
        AND extra.polpermissive
        AND (0 = ANY(extra.polroles) OR EXISTS (
          SELECT 1 FROM unnest(extra.polroles) role_id
          WHERE role_id <> 0 AND pg_has_role(current_user, role_id, 'USAGE')
        ))
    ), false) AS protected,
  locale_polcmd, locale_polpermissive, locale_applies, locale_qual_absent, locale_withcheck
FROM catalog ORDER BY table_name
`;

export interface RlsCatalogRow {
  table_name: string;
  runtime_role_safe: boolean;
  protected: boolean;
  locale_polcmd: string | null;
  locale_polpermissive: boolean | null;
  locale_applies: boolean | null;
  locale_qual_absent: boolean | null;
  locale_withcheck: string | null;
}

// Bounded structural recognizer for the migration-0077 self-write predicate:
//   OR(scope = 'org', AND(scope = 'user', user_id = current_setting('app.current_user_id', true)))
// It normalizes whitespace, redundant parentheses, recognized text-literal casts,
// equality operand order and AND/OR sibling order, and rejects anything else
// without evaluating the expression. It is not a general SQL equivalence check.
type PredNode =
  | { kind: 'or'; items: PredNode[] }
  | { kind: 'and'; items: PredNode[] }
  | { kind: 'cmp'; column: string; literal: string }
  | { kind: 'cmpcall'; column: string; fn: string; setting: string; missingOk: boolean };

const TEXT_CASTS = new Set([
  'text', 'character varying', 'varchar', 'name',
  'pg_catalog.text', 'pg_catalog."char"', '"char"', 'char',
]);

interface Token { type: string; value: string }

function tokenizePredicate(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '(' || ch === ')' || ch === ',' || ch === '=') { tokens.push({ type: ch, value: ch }); i++; continue; }
    if (ch === ':' && input[i + 1] === ':') { tokens.push({ type: '::', value: '::' }); i += 2; continue; }
    if (ch === "'") {
      let j = i + 1;
      let value = '';
      for (;;) {
        if (j >= input.length) throw new Error('unterminated literal');
        if (input[j] === "'" && input[j + 1] === "'") { value += "'"; j += 2; continue; }
        if (input[j] === "'") break;
        value += input[j]; j++;
      }
      tokens.push({ type: 'string', value });
      i = j + 1;
      continue;
    }
    const word = /^[A-Za-z_][A-Za-z0-9_.$]*/.exec(input.slice(i));
    if (word) { tokens.push({ type: 'word', value: word[0] }); i += word[0].length; continue; }
    const num = /^[0-9]+/.exec(input.slice(i));
    if (num) { tokens.push({ type: 'word', value: num[0] }); i += num[0].length; continue; }
    throw new Error(`unsupported character in predicate: ${ch}`);
  }
  return tokens;
}

function parsePredicate(tokens: Token[]): PredNode {
  let pos = 0;
  const peek = () => tokens[pos];
  const take = (type: string, value?: string) => {
    const token = tokens[pos];
    if (!token || token.type !== type || (value !== undefined && token.value.toUpperCase() !== value)) {
      throw new Error(`expected ${value ?? type}, found ${token ? token.value : 'end'}`);
    }
    pos++;
    return token;
  };
  const takeCast = () => {
    // '::' type-name, optionally multiword or parenthesized length; must be recognized text cast.
    take('::');
    let name = take('word').value;
    if (name === 'character' && peek()?.type === 'word' && peek().value === 'varying') {
      take('word');
      name = 'character varying';
    }
    if (peek()?.type === 'string') { name = take('string').value; }
    if (peek()?.type === '(') {
      take('(');
      take('word'); // length digits
      take(')');
    }
    const bare = name.replace(/^pg_catalog\./, '').replace(/\.$/, '');
    if (!TEXT_CASTS.has(name) && !TEXT_CASTS.has(bare)) {
      throw new Error(`unrecognized cast: ${name}`);
    }
  };
  const parseOperand = (): { column?: string; literal?: string; call?: { fn: string; setting: string; missingOk: boolean } } => {
    const token = peek();
    if (!token) throw new Error('missing operand');
    if (token.type === 'string') {
      take('string');
      if (peek()?.type === '::') takeCast();
      return { literal: token.value };
    }
    if (token.type === 'word') {
      const word = take('word').value;
      if (word.toUpperCase() === 'TRUE') return { literal: '__boolean_true__' };
      if (peek()?.type === '::') { takeCast(); return { column: word }; }
      if (peek()?.type === '(') {
        // Function call: only the built-in current_setting(text, boolean) form survives.
        if (word.includes('.')) throw new Error(`qualified function name rejected: ${word}`);
        if (word !== 'current_setting') throw new Error(`function rejected: ${word}`);
        take('(');
        const settingToken = take('string');
        if (peek()?.type === '::') takeCast();
        take(',');
        const argToken = take('word');
        if (argToken.value.toUpperCase() !== 'TRUE' && argToken.value.toUpperCase() !== 'FALSE') {
          throw new Error('second current_setting argument must be boolean literal');
        }
        take(')');
        if (peek()?.type === '::') takeCast();
        return { call: { fn: word, setting: settingToken.value, missingOk: argToken.value.toUpperCase() === 'TRUE' } };
      }
      return { column: word };
    }
    throw new Error(`unexpected operand: ${token.value}`);
  };
  const parseAtom = (): PredNode => {
    if (peek()?.type === '(') {
      take('(');
      const inner = parseOr();
      take(')');
      return inner;
    }
    const left = parseOperand();
    take('=', '=');
    const right = parseOperand();
    if (left.column !== undefined && right.literal !== undefined && right.literal !== '__boolean_true__') {
      return { kind: 'cmp', column: left.column, literal: right.literal };
    }
    if (right.column !== undefined && left.literal !== undefined && left.literal !== '__boolean_true__') {
      return { kind: 'cmp', column: right.column, literal: left.literal };
    }
    if (left.column !== undefined && right.call) {
      return { kind: 'cmpcall', column: left.column, ...right.call };
    }
    if (right.column !== undefined && left.call) {
      return { kind: 'cmpcall', column: right.column, ...left.call };
    }
    throw new Error('comparison shape not in the permitted predicate structure');
  };
  const parseAnd = (): PredNode => {
    const items = [parseAtom()];
    while (peek()?.type === 'word' && peek().value.toUpperCase() === 'AND') { take('word'); items.push(parseAtom()); }
    return items.length === 1 ? items[0] : { kind: 'and', items };
  };
  const parseOr = (): PredNode => {
    const items = [parseAnd()];
    while (peek()?.type === 'word' && peek().value.toUpperCase() === 'OR') { take('word'); items.push(parseAnd()); }
    return items.length === 1 ? items[0] : { kind: 'or', items };
  };
  const root = parseOr();
  if (pos !== tokens.length) throw new Error('trailing unparsed predicate content');
  return root;
}

function flatten(node: PredNode, kind: 'or' | 'and'): PredNode[] {
  return node.kind === kind ? node.items.flatMap(item => flatten(item, kind)) : [node];
}

export function localeSelfWritePredicateMatches(deparsed: string): boolean {
  try {
    const root = parsePredicate(tokenizePredicate(deparsed));
    const branches = flatten(root, 'or');
    if (branches.length !== 2) return false;
    const isOrgBranch = (node: PredNode) =>
      node.kind === 'cmp' && node.column === 'scope' && node.literal === 'org';
    if (!branches.some(isOrgBranch)) return false;
    const userBranch = branches.find(node => !isOrgBranch(node));
    if (!userBranch) return false;
    const conjuncts = flatten(userBranch, 'and');
    if (conjuncts.length !== 2) return false;
    const hasScopeUser = conjuncts.some(node =>
      node.kind === 'cmp' && node.column === 'scope' && node.literal === 'user');
    const hasSelfComparison = conjuncts.some(node =>
      node.kind === 'cmpcall' && node.column === 'user_id' && node.fn === 'current_setting'
      && node.setting === 'app.current_user_id' && node.missingOk === true);
    return hasScopeUser && hasSelfComparison;
  } catch {
    return false;
  }
}

export function assertRlsCatalog(rows: RlsCatalogRow[]): void {
  if (!tenantTableNames.length || new Set(tenantTableNames).size !== tenantTableNames.length
    || rows.length !== tenantTableNames.length
    || rows.some((row, index) => row.table_name !== tenantTableNames[index]
      || row.runtime_role_safe !== true || row.protected !== true)) {
    throw new Error('Effective tenant RLS catalog or runtime role is unsafe');
  }
  // Migration 0077 composition: INSERT-only, RESTRICTIVE, applicable to the
  // effective role, no USING qualification, and the exact self-write predicate
  // structure. Absent metadata fails closed for this table.
  const localeRow = rows.find(row => row.table_name === 'ui_locale_preference');
  if (!localeRow
    || localeRow.locale_polcmd !== 'a'
    || localeRow.locale_polpermissive !== false
    || localeRow.locale_applies !== true
    || localeRow.locale_qual_absent !== true
    || typeof localeRow.locale_withcheck !== 'string'
    || !localeSelfWritePredicateMatches(localeRow.locale_withcheck)) {
    throw new Error('Effective tenant RLS catalog or runtime role is unsafe');
  }
}
