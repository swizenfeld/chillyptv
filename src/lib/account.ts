import type { AccountInfo } from './types';

export type AccountTone = 'ok' | 'warn' | 'bad' | 'unknown';

export interface AccountStatus {
  tone: AccountTone;
  /** "Active", "Expired", "Disabled", "Banned", "Trial"… */
  label: string;
  /** "83 days left", "Expired 3 days ago", "No expiry date". */
  expiry: string;
  /** "1 of 2 connections in use". */
  connections: string;
}

const DAY = 86_400_000;

/** A provider account's state as a user card shows it. */
export function accountStatus(info: AccountInfo, now = Date.now()): AccountStatus {
  const raw = (info.status || '').trim();
  const expired = info.expDate !== undefined && info.expDate <= now;
  const label = expired ? 'Expired' : raw && !/^active$/i.test(raw) ? raw[0].toUpperCase() + raw.slice(1).toLowerCase() : info.isTrial ? 'Trial' : 'Active';
  let expiry: string;
  if (info.expDate === undefined) expiry = 'No expiry date';
  else if (expired) {
    const ago = Math.floor((now - info.expDate) / DAY);
    expiry = ago < 1 ? 'Expired today' : `Expired ${ago} day${ago === 1 ? '' : 's'} ago`;
  } else {
    const left = Math.ceil((info.expDate - now) / DAY);
    expiry = left <= 1 ? 'Expires today' : `${left} days left`;
  }
  const daysLeft = info.expDate !== undefined ? (info.expDate - now) / DAY : Infinity;
  const tone: AccountTone = expired || !['Active', 'Trial'].includes(label) ? 'bad' : daysLeft < 7 ? 'warn' : 'ok';
  const max = Math.max(1, info.maxConnections || 1);
  const connections = `${info.activeCons} of ${max} connection${max === 1 ? '' : 's'} in use`;
  return { tone, label, expiry, connections };
}
