import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { XtreamClient } from '../lib/xtream';
import { useCatalog } from './catalog';
import type { AccountInfo, Profile } from '../lib/types';

/** One user's provider account as last checked: shown at once on the Users screen, then refreshed. */
export interface AccountEntry {
  info?: AccountInfo;
  checkedAt?: number;
  error?: string;
  checking?: boolean;
}

interface AccountsState {
  byProfile: Record<string, AccountEntry>;
  /** Asks the provider (Xtream accounts only) unless checked in the last few minutes. */
  check: (profile: Profile, force?: boolean) => Promise<void>;
  record: (profileId: string, info: AccountInfo) => void;
  forget: (profileId: string) => void;
}

const FRESH_MS = 5 * 60_000;
const inflight = new Map<string, Promise<void>>();

export const useAccounts = create<AccountsState>()(
  persist(
    (set, get) => ({
      byProfile: {},
      record: (profileId, info) => set((s) => ({ byProfile: { ...s.byProfile, [profileId]: { info, checkedAt: Date.now() } } })),
      forget: (profileId) =>
        set((s) => {
          const byProfile = { ...s.byProfile };
          delete byProfile[profileId];
          return { byProfile };
        }),
      check: (profile, force = false) => {
        if (profile.type !== 'xtream') return Promise.resolve();
        const prev = get().byProfile[profile.id];
        if (!force && prev?.checkedAt && Date.now() - prev.checkedAt < FRESH_MS && !prev.error) return Promise.resolve();
        const running = inflight.get(profile.id);
        if (running) return running;
        const patch = (e: Partial<AccountEntry>) => set((s) => ({ byProfile: { ...s.byProfile, [profile.id]: { ...s.byProfile[profile.id], ...e } } }));
        patch({ checking: true });
        const job = (async () => {
          try {
            const info = await new XtreamClient(profile).account(AbortSignal.timeout?.(20_000));
            patch({ info, checkedAt: Date.now(), error: undefined, checking: false });
          } catch (e) {
            patch({ error: (e as Error).message, checkedAt: Date.now(), checking: false });
          } finally {
            inflight.delete(profile.id);
          }
        })();
        inflight.set(profile.id, job);
        return job;
      },
    }),
    {
      name: 'chilly.accounts',
      // Only what was learned is kept; "checking" and errors are for this session.
      partialize: (s) => ({ byProfile: Object.fromEntries(Object.entries(s.byProfile).map(([k, v]) => [k, { info: v.info, checkedAt: v.checkedAt }])) }),
    },
  ),
);

// The account the app already fetched for the current user keeps its card up to date for free.
useCatalog.subscribe((s, prev) => {
  if (s.account && s.profileId && s.account !== prev.account) useAccounts.getState().record(s.profileId, s.account);
});
