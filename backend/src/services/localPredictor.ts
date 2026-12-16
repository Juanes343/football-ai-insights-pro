/**
 * Predictor Poisson + Elo dentro del backend (port 1:1 de ai-service/app/models/predictor.py,
 * camino de predicción con MODEL_BLEND_WEIGHT = 0, que es el que corre en producción).
 *
 * Por qué: el AI Service en Render (plan gratis) se duerme y, al despertar, la primera
 * predicción caía en timeout. Calcularlo aquí elimina esa llamada y el segundo servidor.
 * El XGBoost sigue en ai-service/ para cuando se valide (AI_SERVICE_MODE=remote).
 *
 * Los ratings Elo salen de `python train_model.py` (ai-service/models_saved/elo_ratings.json):
 * al regenerarlos, copiar ese archivo a backend/src/data/elo_ratings.json.
 */
import eloRatingsJson from '../data/elo_ratings.json';

export const LOCAL_MODEL_VERSION = '4.0.0';

const DEFAULT_ELO = 1500.0;
const LEAGUE_AVG = 1.3;
const HOME_ADV = 65.0;
const ELO_PER_GOAL = 130.0;
const MAX_GOALS = 8;

const ELO: Record<string, number> = eloRatingsJson as Record<string, number>;

export interface SimpleMatch {
  homeTeamId?: number;
  awayTeamId?: number;
  homeScore?: number | null;
  awayScore?: number | null;
  date?: string;
}

export interface LocalPredictionInput {
  fixtureId: number;
  homeTeamId: number;
  awayTeamId: number;
  homeLastMatches: SimpleMatch[];
  awayLastMatches: SimpleMatch[];
}

export interface LocalPredictionOutput {
  fixtureId: number;
  predictedOutcome: 'HOME_WIN' | 'DRAW' | 'AWAY_WIN';
  homeWinProb: number;
  drawProb: number;
  awayWinProb: number;
  confidence: number;
  expectedHomeGoals: number;
  expectedAwayGoals: number;
  mostLikelyScore: string;
  btts: number;
  over25: number;
  modelVersion: string;
  modelWeight: number;
  featureImportance: Record<string, number>;
}

const round = (x: number, d: number) => {
  const f = 10 ** d;
  return Math.round(x * f) / f;
};

export function teamElo(teamId: number): number {
  const v = ELO[String(teamId)];
  return typeof v === 'number' ? v : DEFAULT_ELO;
}

/** Promedio de goles a favor (scored) o en contra de un equipo en sus partidos. */
function avgGoals(matches: SimpleMatch[], teamId: number, scored: boolean): number {
  if (!matches.length) return 1.2;
  let sum = 0;
  for (const m of matches) {
    const home = m.homeTeamId === teamId;
    const hs = m.homeScore || 0;
    const as = m.awayScore || 0;
    sum += scored ? (home ? hs : as) : (home ? as : hs);
  }
  return sum / matches.length;
}

function expectedGoals(req: LocalPredictionInput, homeElo: number, awayElo: number): [number, number] {
  const homeAttack = avgGoals(req.homeLastMatches, req.homeTeamId, true);
  const homeDefence = avgGoals(req.homeLastMatches, req.homeTeamId, false);
  const awayAttack = avgGoals(req.awayLastMatches, req.awayTeamId, true);
  const awayDefence = avgGoals(req.awayLastMatches, req.awayTeamId, false);

  // 1) Por forma reciente (con ventaja local)
  const homeXgForm = Math.max(0.2, homeAttack * (awayDefence / LEAGUE_AVG) * 1.1);
  const awayXgForm = Math.max(0.2, awayAttack * (homeDefence / LEAGUE_AVG));

  // 2) Por Elo (supremacía del más fuerte), con piso de goles totales
  const totalForm = homeXgForm + awayXgForm;
  const total = totalForm >= 1.6 ? totalForm : 1.6;
  const sup = (homeElo + HOME_ADV - awayElo) / ELO_PER_GOAL;
  const homeXgElo = Math.max(0.15, total / 2 + sup / 2);
  const awayXgElo = Math.max(0.15, total / 2 - sup / 2);

  // 3) Mezcla 50/50
  return [0.5 * homeXgForm + 0.5 * homeXgElo, 0.5 * awayXgForm + 0.5 * awayXgElo];
}

function factorial(n: number): number {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

/** Distribución de marcadores con dos Poisson independientes. */
export function poissonMarkets(homeXg: number, awayXg: number) {
  const ph: number[] = [];
  const pa: number[] = [];
  for (let k = 0; k <= MAX_GOALS; k++) {
    ph.push((Math.exp(-homeXg) * homeXg ** k) / factorial(k));
    pa.push((Math.exp(-awayXg) * awayXg ** k) / factorial(k));
  }
  let homeWin = 0, draw = 0, awayWin = 0, btts = 0, over25 = 0;
  let bestI = 0, bestJ = 0, bestP = -1;
  for (let i = 0; i <= MAX_GOALS; i++) {
    for (let j = 0; j <= MAX_GOALS; j++) {
      const p = ph[i] * pa[j];
      if (i > j) homeWin += p;
      else if (i === j) draw += p;
      else awayWin += p;
      if (i > 0 && j > 0) btts += p;
      if (i + j >= 3) over25 += p;
      if (p > bestP) { bestI = i; bestJ = j; bestP = p; }
    }
  }
  const total = homeWin + draw + awayWin || 1;
  return { home: homeWin / total, draw: draw / total, away: awayWin / total, btts, over25, bestI, bestJ };
}

export function predictLocal(req: LocalPredictionInput): LocalPredictionOutput {
  const homeElo = teamElo(req.homeTeamId);
  const awayElo = teamElo(req.awayTeamId);
  const [homeXg, awayXg] = expectedGoals(req, homeElo, awayElo);
  const pm = poissonMarkets(homeXg, awayXg);

  const probs = [pm.home, pm.draw, pm.away];
  // argmax con desempate al primero (igual que np.argmax)
  let idx = 0;
  for (let k = 1; k < 3; k++) if (probs[k] > probs[idx]) idx = k;
  const outcome = (['HOME_WIN', 'DRAW', 'AWAY_WIN'] as const)[idx];

  return {
    fixtureId: req.fixtureId,
    predictedOutcome: outcome,
    homeWinProb: round(pm.home, 4),
    drawProb: round(pm.draw, 4),
    awayWinProb: round(pm.away, 4),
    confidence: round(probs[idx], 4),
    expectedHomeGoals: round(homeXg, 2),
    expectedAwayGoals: round(awayXg, 2),
    mostLikelyScore: `${pm.bestI}-${pm.bestJ}`,
    btts: round(pm.btts, 4),
    over25: round(pm.over25, 4),
    modelVersion: LOCAL_MODEL_VERSION,
    modelWeight: 0,
    featureImportance: {},
  };
}
