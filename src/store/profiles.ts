import { forgetCatalog } from './catalog';
import { forgetGuide } from './epg';
import { useLibrary } from './library';
import { useAccounts } from './accounts';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { del } from 'idb-keyval';
import type { Profile } from '../lib/types';

/** The users (IPTV accounts: Xtream logins or M3U playlists) on this device, and which is in use. */
interface ProfilesState {
  profiles: Profile[];
  activeId: string | null;
  /** Show the Users screen when the app opens (with two or more users) instead of the last one. */
  pickOnStart: boolean;
  add: (p: Profile) => void;
  update: (id: string, patch: Partial<Profile>) => void;
  /** Deletes a user and everything kept for it on this device (favourites, history, saved lists). */
  remove: (id: string) => void;
  setActive: (id: string | null) => void;
  setPickOnStart: (v: boolean) => void;
  replaceAll: (profiles: Profile[], activeId?: string | null) => void;
}

export const PROFILE_COLORS = ['#e50914', '#c8963e', '#2f9e74', '#3f6fd1', '#8b5cf6', '#be3a68', '#2c8f9a', '#6b6b72'];

export const useProfiles = create<ProfilesState>()(
  persist(
    (set) => ({
      profiles: [],
      activeId: null,
      pickOnStart: false,
      add: (p) => set((s) => ({ profiles: [...s.profiles, { ...p, lastUsedAt: Date.now() }], activeId: p.id })),
      update: (id, patch) => set((s) => ({ profiles: s.profiles.map((p) => (p.id === id ? { ...p, ...patch } : p)) })),
      remove: (id) => {
        void forgetCatalog(id);
        void forgetGuide(id);
        void del(`m3u:${id}`);
        useLibrary.getState().forgetProfile(id);
        useAccounts.getState().forget(id);
        set((s) => ({ profiles: s.profiles.filter((p) => p.id !== id), activeId: s.activeId === id ? null : s.activeId }));
      },
      setActive: (id) => set((s) => ({ activeId: id, profiles: s.profiles.map((p) => (p.id === id ? { ...p, lastUsedAt: Date.now() } : p)) })),
      setPickOnStart: (pickOnStart) => set({ pickOnStart }),
      replaceAll: (profiles, activeId) => set((s) => ({ profiles, activeId: activeId === undefined ? s.activeId : activeId })),
    }),
    { name: 'chilly.profiles', version: 1 },
  ),
);

export function useActiveProfile(): Profile | null {
  return useProfiles((s) => s.profiles.find((p) => p.id === s.activeId) ?? null);
}

export function getActiveProfile(): Profile | null {
  const s = useProfiles.getState();
  return s.profiles.find((p) => p.id === s.activeId) ?? null;
}

/**
 * Whether the user has been chosen since the app opened. With "choose a user when the app opens"
 * on, nothing is loaded until then (not the last user's channels only to switch away from them).
 */
export const useStartup = create<{ picked: boolean; pick: () => void }>()((set) => ({ picked: false, pick: () => set({ picked: true }) }));

/** True while the app should show the Users screen first. */
export function useAwaitingPick(): boolean {
  const ask = useProfiles((s) => s.pickOnStart && s.profiles.length > 1);
  const picked = useStartup((s) => s.picked);
  return ask && !picked;
}
