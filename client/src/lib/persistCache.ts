import { persistQueryClientRestore, persistQueryClientSubscribe } from '@tanstack/react-query-persist-client';
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';
import { del, get, keys, set } from 'idb-keyval';
import { queryClient } from './queryClient';

/**
 * Keeps the query cache on the device (IndexedDB), so reopening the app on a
 * weak connection shows the library, scores and opened courses at once; they
 * then refresh in the background as usual.
 *
 * - Saved separately for each user, and only restored for that same user.
 * - Deleted on sign-out; only one person's copy is ever kept on the device.
 * - Discarded after 7 days, or when CACHE_VERSION changes (bump it when the
 *   shape of cached data changes).
 */
const CACHE_VERSION = '1';
const MAX_AGE = 7 * 24 * 3600 * 1000;
const PREFIX = 'studywise-cache:';

// IndexedDB can be unavailable (some private modes) or full: the app then
// simply works without the saved copy
const storage = {
  getItem: async (key: string) => {
    try {
      return (await get<string>(key)) ?? null;
    } catch {
      return null;
    }
  },
  setItem: async (key: string, value: string) => {
    try {
      await set(key, value);
    } catch {
      // not saved this time
    }
  },
  removeItem: async (key: string) => {
    try {
      await del(key);
    } catch {
      // nothing to remove
    }
  },
};

let activeUser: string | null = null;
let stopSaving: (() => void) | null = null;
let switching: Promise<void> = Promise.resolve();

/**
 * Switch the saved cache to this user (null = signed out). Resolves once a
 * saved copy, if any, is back in the cache, so the first screen can use it.
 */
export function switchSavedCache(userId: string | null): Promise<void> {
  // Same user again (sign-in fires more than one auth event): wait for the same restore
  if (userId === activeUser) return switching;
  // Stop saving the previous user's data before anything else happens
  stopSaving?.();
  stopSaving = null;
  activeUser = userId;
  switching = restoreFor(userId);
  return switching;
}

async function restoreFor(userId: string | null): Promise<void> {

  // Only one person's data is ever kept on the device
  await forgetSavedCaches(userId);
  if (!userId) return;

  const persister = createAsyncStoragePersister({ storage, key: PREFIX + userId, throttleTime: 2000 });
  const options = {
    queryClient,
    persister,
    maxAge: MAX_AGE,
    buster: CACHE_VERSION,
    dehydrateOptions: {
      // Only finished, successful data; never errors or requests in flight
      shouldDehydrateQuery: (query: { state: { status: string } }) => query.state.status === 'success',
    },
  };
  try {
    // Restoring never replaces newer data already fetched in this session
    await persistQueryClientRestore(options);
  } catch {
    // A damaged copy is removed by the library; start empty
  }
  if (activeUser !== userId) return; // signed out while restoring
  stopSaving = persistQueryClientSubscribe(options);
}

/** Remove the saved caches of everyone except `keep` (null: everyone) */
async function forgetSavedCaches(keep: string | null): Promise<void> {
  try {
    const all = await keys();
    const others = all.filter((k) => String(k).startsWith(PREFIX) && String(k) !== PREFIX + keep);
    await Promise.all(others.map((k) => del(k)));
  } catch {
    // IndexedDB unavailable: nothing was saved
  }
}
