import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ModelProfile } from '@/lib/api';
import type { TalentRosterProfile } from '@/lib/talent-roster';

const receipts = vi.hoisted(() => ({ current: [] as TalentRosterProfile[] }));
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: () => [receipts.current, () => undefined],
}));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: import('react').ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
vi.mock('./LocaleProvider', async () => {
  const { CATALOGS } = await import('@axiom/core');
  return {
    useLocale: () => ({
      locale: 'en',
      t: (key: string) => CATALOGS.en[key] ?? key,
    }),
  };
});

import TalentRoster from './TalentRoster';

const profile = (id: string, displayName: string) => ({
  id, displayName, handle: id, bio: null, isActive: true,
});
const existing = profile('existing', 'Existing creator');
const created = profile('created', 'Receipt name');
const confirmed = { ...created, displayName: 'Server-confirmed name', isActive: false };
const render = (totalCount: number | null, models: TalentRosterProfile[]) => renderToStaticMarkup(
  <TalentRoster models={models as ModelProfile[]} totalCount={totalCount} nextCursor="next" error={false} />,
);
const count = (html: string) => html.match(/<div class="stat-card">.*?<strong>([^<]*)<\/strong>/)?.[1];

describe('talent roster with separately refreshed count and page', () => {
  it('does not double-count a confirmed creation whose row is off the current server page', () => {
    receipts.current = [created];
    const html = render(102, [existing]);
    expect(count(html)).toBe('102');
    expect(html).toContain('Receipt name');
    expect(html).toContain('<p class="subtle" role="status">Not yet confirmed in refreshed roster</p>');
  });

  it('replaces provisional data with the matching server row and removes the pending note', () => {
    receipts.current = [created];
    const html = render(102, [existing, confirmed]);
    expect(count(html)).toBe('102');
    expect(html).toContain('Server-confirmed name');
    expect(html).not.toContain('Receipt name');
    expect(html).not.toContain('role="status"');
  });

  it('does not turn an unavailable count into a numeric count', () => {
    receipts.current = [created];
    const html = render(null, [existing]);
    expect(count(html)).toBe('Unavailable');
    expect(html).toContain('role="status"');
  });
});
