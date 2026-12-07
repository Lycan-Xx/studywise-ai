import { QueryClient } from "@tanstack/react-query";

/**
 * The shared cache for server data. Screens show what is cached straight away
 * and refresh it in the background (stale-while-revalidate):
 *
 * - Data counts as fresh for 30 s, so moving between pages doesn't refetch.
 * - After that it is refetched when a screen that uses it opens, when the tab
 *   regains focus, and when the connection comes back.
 * - Every change the user makes refreshes what it affects (see lib/queries.ts),
 *   so their own actions always show at once.
 *
 * The server sends ETags, so a refetch of unchanged data is an empty
 * "304 Not Modified" reply rather than the whole payload again.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 30 * 60_000,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      // Weak mobile connections drop requests: try twice more, 1 s then 2 s later
      retry: 2,
      retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
    },
    mutations: {
      retry: false,
    },
  },
});
