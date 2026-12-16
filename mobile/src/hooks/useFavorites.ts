import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import type { League, Team } from '@/types';

interface FavoritesData {
  teams: { team: Team }[];
  leagues: { league: League }[];
}

const KEY = ['favorites'];
const EMPTY: FavoritesData = { teams: [], leagues: [] };

/**
 * Equipos y ligas favoritas del usuario (sincronizadas con el backend).
 * Los ids expuestos son los externalId de API-Football, igual que en Match.
 */
export function useFavorites() {
  const accessToken = useAuthStore((s) => s.accessToken);
  const qc = useQueryClient();

  const query = useQuery<FavoritesData>({
    queryKey: KEY,
    queryFn: async () => {
      const { data } = await api.get<{ data: FavoritesData }>('/users/favorites');
      return data.data ?? EMPTY;
    },
    enabled: !!accessToken,
    staleTime: 5 * 60_000,
  });

  const teamIds = useMemo(() => new Set((query.data?.teams ?? []).map((f) => f.team?.externalId)), [query.data]);
  const leagueIds = useMemo(() => new Set((query.data?.leagues ?? []).map((f) => f.league?.externalId)), [query.data]);

  const toggle = useMutation({
    mutationFn: async (v: { kind: 'team'; item: Team } | { kind: 'league'; item: League }) => {
      await api.post(`/users/favorites/${v.kind}/${v.item.externalId}`);
    },
    // Actualización optimista: la estrella cambia al instante y se revierte si falla.
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: KEY });
      const prev = qc.getQueryData<FavoritesData>(KEY) ?? EMPTY;
      const next: FavoritesData = { teams: [...prev.teams], leagues: [...prev.leagues] };
      if (v.kind === 'team') {
        const has = next.teams.some((f) => f.team?.externalId === v.item.externalId);
        next.teams = has ? next.teams.filter((f) => f.team?.externalId !== v.item.externalId) : [...next.teams, { team: v.item }];
      } else {
        const has = next.leagues.some((f) => f.league?.externalId === v.item.externalId);
        next.leagues = has ? next.leagues.filter((f) => f.league?.externalId !== v.item.externalId) : [...next.leagues, { league: v.item }];
      }
      qc.setQueryData(KEY, next);
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(KEY, ctx.prev);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });

  return {
    enabled: !!accessToken,
    teamIds,
    leagueIds,
    isFavoriteTeam: (externalId?: number) => externalId != null && teamIds.has(externalId),
    isFavoriteLeague: (externalId?: number) => externalId != null && leagueIds.has(externalId),
    toggleTeam: (team: Team) => toggle.mutate({ kind: 'team', item: team }),
    toggleLeague: (league: League) => toggle.mutate({ kind: 'league', item: league }),
  };
}
