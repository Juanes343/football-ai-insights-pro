import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { ApiResponse, Prediction, WorldCupGroup } from '@/types';

export function useMatchPrediction(externalId: number) {
  return useQuery<Prediction>({
    queryKey: ['prediction', externalId],
    queryFn: async () => {
      const { data } = await api.get<ApiResponse<Prediction>>(`/predictions/match/${externalId}`);
      return data.data;
    },
    enabled: !!externalId,
  });
}

export function useTopPredictions() {
  return useQuery<Prediction[]>({
    queryKey: ['predictions', 'top'],
    queryFn: async () => {
      const { data } = await api.get<ApiResponse<Prediction[]>>('/predictions/top');
      return data.data;
    },
  });
}

export function useTodayPredictions() {
  return useQuery<Prediction[]>({
    queryKey: ['predictions', 'today'],
    queryFn: async () => {
      const { data } = await api.get<ApiResponse<Prediction[]>>('/predictions/today');
      return data.data;
    },
  });
}

export interface ResultItem {
  externalId: number;
  home: string;
  away: string;
  homeLogo: string | null;
  awayLogo: string | null;
  league: string;
  homeScore: number;
  awayScore: number;
  predicted: 'HOME_WIN' | 'DRAW' | 'AWAY_WIN';
  actual: 'HOME_WIN' | 'DRAW' | 'AWAY_WIN';
  correct: boolean;
  confidence: number;
}
export interface DayResults {
  date: string;
  total: number;
  correct: number;
  accuracy: number;
  items: ResultItem[];
}

export function useResults(date: string) {
  return useQuery<DayResults>({
    queryKey: ['results', date],
    queryFn: async () => {
      const { data } = await api.get<ApiResponse<DayResults>>(`/predictions/results/${date}`);
      return data.data;
    },
    staleTime: 15 * 60_000,
  });
}

export function useWorldCup() {
  return useQuery<WorldCupGroup[]>({
    queryKey: ['worldcup'],
    queryFn: async () => {
      const { data } = await api.get<ApiResponse<{ groups: WorldCupGroup[] }>>('/predictions/worldcup');
      return data.data.groups;
    },
    staleTime: 10 * 60_000,
  });
}

interface AccuracyBlock { correct: number; total: number; accuracy: number }
export interface AccuracySummary {
  yesterday: AccuracyBlock & { date: string };
  // Ausente si el backend aún no está actualizado.
  last30Days?: AccuracyBlock & { days: number; highConfidence: AccuracyBlock & { minConfidence: number } };
}

export function useAccuracy() {
  return useQuery<AccuracySummary>({
    queryKey: ['accuracy'],
    queryFn: async () => {
      const { data } = await api.get<ApiResponse<AccuracySummary>>('/predictions/accuracy');
      return data.data;
    },
    staleTime: 60 * 60_000,
  });
}

// Solo publicamos el % de aciertos si es bueno Y tiene muestra suficiente
// (con 3 partidos un "100%" sería engañoso).
export const ACCURACY_MIN_RATE = 0.58;
export const ACCURACY_MIN_SAMPLE = 30;

/** Devuelve qué cifra mostrar (general o de confianza alta), o null para ocultar la tarjeta. */
export function pickAccuracyToShow(s?: AccuracySummary) {
  const l = s?.last30Days;
  if (!l) return null;
  const ok = (b: AccuracyBlock) => b.total >= ACCURACY_MIN_SAMPLE && b.accuracy >= ACCURACY_MIN_RATE;
  if (ok(l)) return { ...l, scope: 'all' as const, days: l.days };
  if (l.highConfidence && ok(l.highConfidence)) return { ...l.highConfidence, scope: 'high' as const, days: l.days };
  return null;
}

export interface FormItem {
  result: 'W' | 'D' | 'L';
  goalsFor: number;
  goalsAgainst: number;
  home: boolean;
  opponent: string;
  opponentLogo: string | null;
  date: string | null;
}
export interface TeamTrends {
  matches: number;
  avgGoalsFor: number;
  avgGoalsAgainst: number;
  over25: number;
  btts: number;
  cleanSheets: number;
  failedToScore: number;
  wins: number;
}
interface SourceProbs { homeWinProb: number; drawProb: number; awayWinProb: number }
export interface AdvancedAnalysis {
  form: { home: FormItem[]; away: FormItem[] };
  trends: { home: TeamTrends | null; away: TeamTrends | null };
  h2h: {
    matches: { date: string | null; home: string; away: string; homeGoals: number; awayGoals: number }[];
    homeWins: number;
    draws: number;
    awayWins: number;
  };
  sources: {
    model: SourceProbs | null;
    api: SourceProbs | null;
    market: { home: number; draw: number; away: number } | null;
  } | null;
  expectedGoals: { home: number | null; away: number | null; mostLikelyScore: string | null } | null;
}

/** Análisis avanzado (solo Premium: el backend responde 403 a usuarios gratis). */
export function useAdvancedAnalysis(externalId: number, enabled: boolean) {
  return useQuery<AdvancedAnalysis>({
    queryKey: ['advanced', externalId],
    queryFn: async () => {
      const { data } = await api.get<ApiResponse<AdvancedAnalysis>>(`/predictions/advanced/${externalId}`);
      return data.data;
    },
    enabled: enabled && !!externalId,
    staleTime: 30 * 60_000,
    retry: 1,
  });
}
