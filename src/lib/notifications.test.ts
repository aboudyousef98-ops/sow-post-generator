import { describe, expect, it } from 'vitest';
import { badgeText, filterItems, type InboxItem } from './notifications';

const item = (id: string, type: InboxItem['type'], readAt?: string) => ({ id, type, readAt }) as InboxItem;
const ITEMS = [item('a', 'assigned'), item('s', 'status', 'x'), item('m', 'mention'), item('c', 'comment', 'x')];

describe('inbox filters', () => {
  it('filters by unread and by type', () => {
    const ids = (f: Parameters<typeof filterItems>[1]) => filterItems(ITEMS, f).map((i) => i.id);
    expect(ids('all')).toEqual(['a', 's', 'm', 'c']);
    expect(ids('unread')).toEqual(['a', 'm']);
    expect([ids('mention'), ids('assigned'), ids('status'), ids('comment')]).toEqual([['m'], ['a'], ['s'], ['c']]);
  });

  it('the badge counts past 50 and stops at 99+', () => {
    expect([badgeText(51), badgeText(99), badgeText(100)]).toEqual(['51', '99', '99+']);
  });
});
