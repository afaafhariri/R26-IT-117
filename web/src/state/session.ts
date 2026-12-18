/** Who is signed in. The session itself is an HttpOnly cookie the page can't
 *  read, so the gateway's /auth/me is the only way to know. */

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchMe, type User } from '../api/auth';
import { clearLegacyRunStorage } from './runStore';

export const ME_KEY = ['me'] as const;

export function useSession() {
  const me = useQuery({ queryKey: ME_KEY, queryFn: fetchMe, retry: false, staleTime: 5 * 60_000 });
  return { user: me.data ?? null, isLoading: me.isPending, error: me.error, retry: me.refetch };
}

/** Call after a successful login or email confirmation. */
export function useSignedIn() {
  const queryClient = useQueryClient();
  return (user: User) => {
    // Drop any cached data from a previous account before recording the new user.
    const previous = queryClient.getQueryData<User | null>(ME_KEY);
    if (!previous || previous.id !== user.id) {
      queryClient.clear();
    }
    clearLegacyRunStorage();
    queryClient.setQueryData(ME_KEY, user);
  };
}
