import { describe, expect, it } from 'vitest';
import { accountStatus } from '../../src/lib/account';
import type { AccountInfo } from '../../src/lib/types';

const now = Date.UTC(2026, 11, 14, 12);
const base: AccountInfo = { username: 'u', status: 'Active', isTrial: false, activeCons: 0, maxConnections: 2, formats: [] };

describe('account status on a user card', () => {
  it('active with days left', () => {
    expect(accountStatus({ ...base, expDate: now + 83 * 86_400_000 - 1000 }, now)).toEqual({ tone: 'ok', label: 'Active', expiry: '83 days left', connections: '0 of 2 connections in use' });
  });
  it('warns in the last week', () => {
    expect(accountStatus({ ...base, expDate: now + 3 * 86_400_000 }, now)).toMatchObject({ tone: 'warn', expiry: '3 days left' });
  });
  it('expired', () => {
    expect(accountStatus({ ...base, expDate: now - 3 * 86_400_000 - 1000 }, now)).toMatchObject({ tone: 'bad', label: 'Expired', expiry: 'Expired 3 days ago' });
  });
  it('disabled or banned by the provider', () => {
    expect(accountStatus({ ...base, status: 'Disabled', expDate: now + 30 * 86_400_000 }, now)).toMatchObject({ tone: 'bad', label: 'Disabled' });
    expect(accountStatus({ ...base, status: 'BANNED' }, now)).toMatchObject({ tone: 'bad', label: 'Banned', expiry: 'No expiry date' });
  });
  it('trial and connections', () => {
    expect(accountStatus({ ...base, isTrial: true, activeCons: 1, maxConnections: 1 }, now)).toMatchObject({ tone: 'ok', label: 'Trial', connections: '1 of 1 connection in use' });
  });
});
