import { prisma } from '../db/prisma';
import { aiService, FALLBACK_MODEL_VERSION } from './ai.service';
import { matchesService } from './matches.service';
import { apiFootballService } from './apiFootball.service';
import { teamStatsService } from './teamStats.service';
import { buildMarkets } from './markets.service';
import { cacheService } from './cache.service';
import { logger } from '../utils/logger';
import { config } from '../config';
import { PredictionOutcome } from '@prisma/client';
import { fixMojibake } from '../utils/text';

type Probs3 = { home: number; draw: number; away: number };

/**
 * Las apps ya publicadas esperan secondOpinion plano ({ provider, homeWinProb, drawProb,
 * awayWinProb, confidence, predictedOutcome }). Desde el ensamblaje v4 se guarda como
 * { model, api, market }: se entrega la opinión de nuestro modelo en el formato antiguo.
 */
function legacySecondOpinion(so: any): any {
  if (!so) return null;
  if ('model' in so && !so.model) return null; // v4 sin nuestro modelo (AI Service caído)
  if (!so.model) return so; // predicción antigua: ya está en formato plano
  const m = so.model;
  return {
    provider: 'model',
    homeWinProb: m.homeWinProb,
    drawProb: m.drawProb,
    awayWinProb: m.awayWinProb,
    confidence: m.confidence,
    predictedOutcome: m.predictedOutcome,
  };
}

/**
 * Convierte una predicción (formato BD) al formato que espera el frontend:
 * renombra bttsProb→btts, over25Prob→over25, predictedHomeGoals→expectedHomeGoals, etc.
 * Si la predicción incluye el partido, lo adapta también (kickoff→startTime).
 */
export function serializePrediction(p: any): any {
  if (!p) return p;
  return {
    id: p.id,
    matchId: p.matchId,
    predictedOutcome: p.predictedOutcome,
    homeWinProb: p.homeWinProb,
    drawProb: p.drawProb,
    awayWinProb: p.awayWinProb,
    confidence: p.confidence,
    expectedHomeGoals: p.predictedHomeGoals ?? null,
    expectedAwayGoals: p.predictedAwayGoals ?? null,
    mostLikelyScore: p.secondOpinion?.model?.mostLikelyScore ?? null,
    btts: p.bttsProb ?? null,
    over25: p.over25Prob ?? null,
    modelVersion: p.modelVersion ?? null,
    provider: p.provider ?? 'model',
    advice: fixMojibake(p.advice),
    comparison: p.comparison ?? null,
    secondOpinion: legacySecondOpinion(p.secondOpinion),
    // Desglose completo por fuente (modelo / API / mercado) para clientes nuevos.
    sources: p.secondOpinion && 'model' in p.secondOpinion ? p.secondOpinion : null,
    createdAt: p.createdAt,
    match: p.match
      ? {
          id: String(p.match.externalId ?? p.match.id),
          externalId: p.match.externalId,
          homeTeam: p.match.homeTeam,
          awayTeam: p.match.awayTeam,
          league: p.match.league,
          startTime: p.match.kickoff,
          status: p.match.status,
          homeScore: p.match.homeScore,
          awayScore: p.match.awayScore,
        }
      : undefined,
  };
}

class PredictionsService {
  async getPredictionForMatch(fixtureId: number) {
    const cacheKey = `prediction:${fixtureId}`;
    const cached = await cacheService.get(cacheKey);
    if (cached) return cached;

    // Try DB first
    let match = await prisma.match.findFirst({ where: { externalId: fixtureId } });
    if (match) {
      const existing = await prisma.prediction.findFirst({
        where: { matchId: match.id },
        orderBy: { createdAt: 'desc' },
      });
      // Una predicción hecha sin nuestro modelo (AI Service caído/dormido) se rehace cuando
      // ya pasó un rato (máx. 1 reintento/hora: cada intento gasta llamadas de API-Football)
      // y el partido no ha empezado, para que entre el modelo real.
      const retryFallback =
        existing?.modelVersion === FALLBACK_MODEL_VERSION &&
        Date.now() - new Date(existing.updatedAt).getTime() > 60 * 60_000 &&
        new Date(match.kickoff).getTime() > Date.now();
      if (existing && !retryFallback) {
        await cacheService.set(cacheKey, existing, existing.modelVersion === FALLBACK_MODEL_VERSION ? 900 : 3600);
        return existing;
      }
    }

    // Datos del partido
    const matchData = await matchesService.getMatchById(fixtureId);
    if (!matchData) return null;

    // Tres fuentes en paralelo: predicción del API, nuestro modelo, y cuotas/lesiones de mercado
    const [apiRaw, our, oddsRaw, fixtureInjuries] = await Promise.all([
      apiFootballService.getApiPredictions(fixtureId).catch(() => null),
      aiService.getPrediction({
        matchId: fixtureId,
        homeTeamId: matchData.homeTeam.externalId,
        awayTeamId: matchData.awayTeam.externalId,
        leagueId: matchData.league.externalId,
        season: matchData.league.season,
        kickoff: matchData.startTime,
      }),
      apiFootballService.getOdds(fixtureId).catch(() => null),
      apiFootballService.getFixtureInjuries(fixtureId).catch(() => []),
    ]);
    const injuries = Array.isArray(fixtureInjuries) ? (fixtureInjuries as any[]) : [];
    const homeInjuries = injuries.filter((i) => i.team?.id === matchData.homeTeam.externalId);
    const awayInjuries = injuries.filter((i) => i.team?.id === matchData.awayTeam.externalId);

    const api = this.parseApiPrediction(apiRaw);
    const market = this.parseOdds(oddsRaw);
    const ourOutcome = this.outcomeFromProbs(our.homeWinProb, our.drawProb, our.awayWinProb);

    // Ensamblaje ponderado entre las fuentes disponibles para este partido (nuestro modelo
    // siempre está disponible; API-Football y el mercado de cuotas solo si trajeron datos válidos).
    // Si el AI Service no respondió, sus números son un respaldo fijo (38/33/28): NO entran
    // al ensamblaje, salvo que no haya ninguna otra fuente.
    const modelOk = !our.isFallback;
    if (!modelOk) logger.warn(`Prediction ${fixtureId}: AI service unavailable, model excluded from ensemble`);
    const sources: { name: string; w: number; p: Probs3 }[] = [];
    if (modelOk) {
      sources.push({ name: 'model', w: config.ensemble.weightModel, p: { home: our.homeWinProb, draw: our.drawProb, away: our.awayWinProb } });
    }
    if (api.valid) {
      sources.push({ name: 'api', w: config.ensemble.weightApi, p: { home: api.homeWinProb, draw: api.drawProb, away: api.awayWinProb } });
    }
    if (market) {
      sources.push({ name: 'market', w: config.ensemble.weightMarket, p: market });
    }
    if (sources.length === 0) {
      sources.push({ name: 'model', w: 1, p: { home: our.homeWinProb, draw: our.drawProb, away: our.awayWinProb } });
    }
    const blended = this.weightedAverageProbs(sources);

    // Ajuste acotado por lesiones/ausencias (no entra al modelo de entrenamiento, solo al predecir)
    const injuryAdj = this.computeInjuryAdjustment(homeInjuries, awayInjuries);
    const primaryProbs = this.applyInjuryAdjustment(blended, injuryAdj);

    const provider = sources.length > 1 ? 'ensemble' : sources[0].name === 'api' ? 'api' : 'model';
    const advice = api.valid ? api.advice : modelOk ? (our.analysisText ?? null) : null;
    const comparison = api.valid ? api.comparison : null;
    const secondOpinion = {
      model: !modelOk ? null : {
        homeWinProb: our.homeWinProb, drawProb: our.drawProb, awayWinProb: our.awayWinProb,
        confidence: our.confidence, predictedOutcome: ourOutcome, modelWeight: our.modelWeight,
        mostLikelyScore: our.mostLikelyScore, featureImportance: our.featureImportance,
      },
      api: api.valid ? { homeWinProb: api.homeWinProb, drawProb: api.drawProb, awayWinProb: api.awayWinProb, advice: api.advice } : null,
      market: market ?? null,
    };

    const predictedOutcome = this.outcomeFromProbs(
      primaryProbs.home, primaryProbs.draw, primaryProbs.away,
    ) as PredictionOutcome;
    const confidence = Math.max(primaryProbs.home, primaryProbs.draw, primaryProbs.away);
    // Se mantiene estable (no depende de qué fuentes se combinaron) para no romper la
    // clave única (matchId, modelVersion) del upsert de abajo; "provider" ya distingue el caso.
    const modelVersion = our.modelVersion;

    // Asegurar que el partido exista en la BD para poder guardar la predicción
    if (!match) {
      match = await this.persistMatch(matchData);
    }

    const data = {
      modelVersion,
      provider,
      homeWinProb: primaryProbs.home,
      drawProb: primaryProbs.draw,
      awayWinProb: primaryProbs.away,
      // Sin modelo real no hay goles esperados/BTTS/over: mejor vacío que inventado.
      bttsProb: modelOk ? our.bttsProb : null,
      over25Prob: modelOk ? our.over25Prob : null,
      under25Prob: modelOk ? our.under25Prob : null,
      predictedHomeGoals: modelOk ? our.predictedHomeGoals : null,
      predictedAwayGoals: modelOk ? our.predictedAwayGoals : null,
      predictedOutcome,
      confidence,
      analysisText: advice,
      advice,
      comparison,
      secondOpinion,
    };

    const prediction = await prisma.prediction.upsert({
      where: { matchId_modelVersion: { matchId: match.id, modelVersion } },
      create: { matchId: match.id, ...data },
      update: data,
    });

    await cacheService.set(cacheKey, prediction, modelOk ? 3600 : 900);
    return prediction;
  }

  /**
   * Evalúa los partidos finalizados de una fecha: compara nuestra predicción guardada
   * con el resultado real, marca acierto/fallo en la BD y devuelve el resumen.
   */
  async evaluateDate(date: string) {
    const matches = (await matchesService.getMatchesByDate(date)) as any[];
    const finished = (Array.isArray(matches) ? matches : []).filter(
      (m) => m.status === 'FINISHED' && m.homeScore != null && m.awayScore != null,
    );
    const ids = finished.map((m) => m.externalId).filter(Boolean);
    if (ids.length === 0) return { date, total: 0, correct: 0, accuracy: 0, items: [] as any[] };

    const preds = await prisma.prediction.findMany({
      where: { match: { externalId: { in: ids } } },
      include: { match: { include: { homeTeam: true, awayTeam: true } } },
      orderBy: { createdAt: 'desc' },
    });
    const predByExt = new Map<number, any>();
    for (const p of preds) {
      const ext = (p as any).match?.externalId;
      if (ext != null && !predByExt.has(ext)) predByExt.set(ext, p);
    }

    let correct = 0;
    const items: any[] = [];
    for (const m of finished) {
      const p = predByExt.get(m.externalId);
      if (!p) continue;
      const actual =
        m.homeScore > m.awayScore ? 'HOME_WIN' : m.homeScore === m.awayScore ? 'DRAW' : 'AWAY_WIN';
      const ok = p.predictedOutcome === actual;
      if (ok) correct++;
      prisma.prediction
        .update({ where: { id: p.id }, data: { actualOutcome: actual as any, wasCorrect: ok } })
        .catch(() => {});
      items.push({
        externalId: m.externalId,
        home: m.homeTeam.name,
        away: m.awayTeam.name,
        homeLogo: m.homeTeam.logo,
        awayLogo: m.awayTeam.logo,
        league: m.league?.name,
        homeScore: m.homeScore,
        awayScore: m.awayScore,
        predicted: p.predictedOutcome,
        actual,
        correct: ok,
        confidence: p.confidence,
      });
    }
    const total = items.length;
    return { date, total, correct, accuracy: total > 0 ? correct / total : 0, items };
  }

  /** Resumen de aciertos de ayer (para el home). */
  async getAccuracySummary() {
    const y = new Date();
    y.setDate(y.getDate() - 1);
    const date = y.toISOString().slice(0, 10);
    const [yest, last30Days] = await Promise.all([this.evaluateDate(date), this.getRecentAccuracy(30)]);
    return {
      yesterday: { date, correct: yest.correct, total: yest.total, accuracy: yest.accuracy },
      last30Days,
    };
  }

  /**
   * Aciertos 1X2 de los partidos jugados en los últimos `days` días (solo predicciones ya
   * evaluadas, la más reciente por partido). Incluye el subconjunto de confianza alta.
   */
  async getRecentAccuracy(days: number) {
    const HIGH_CONFIDENCE = 0.5;
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const preds = await prisma.prediction.findMany({
      where: { wasCorrect: { not: null }, match: { kickoff: { gte: since, lte: new Date() } } },
      select: { matchId: true, wasCorrect: true, confidence: true },
      orderBy: { createdAt: 'desc' },
    });
    const seen = new Set<string>();
    const rows = preds.filter((p) => !seen.has(p.matchId) && seen.add(p.matchId));
    const summarize = (list: typeof rows) => {
      const correct = list.filter((p) => p.wasCorrect).length;
      return { correct, total: list.length, accuracy: list.length > 0 ? correct / list.length : 0 };
    };
    return {
      days,
      ...summarize(rows),
      highConfidence: { minConfidence: HIGH_CONFIDENCE, ...summarize(rows.filter((p) => p.confidence >= HIGH_CONFIDENCE)) },
    };
  }

  /** Predicción del partido enriquecida con mercados (córners, faltas, tarjetas, etc.) y análisis. */
  async getPredictionWithMarkets(fixtureId: number, opts: { userId?: string; role?: string } = {}) {
    const prediction = await this.getPredictionForMatch(fixtureId);
    if (!prediction) return null;
    const serialized = serializePrediction(prediction);

    let full: any = serialized;
    try {
      const matchData = await matchesService.getMatchById(fixtureId);
      if (matchData?.homeTeam && serialized.expectedHomeGoals != null) {
        const [home, away] = await Promise.all([
          teamStatsService.getTeamProfile(matchData.homeTeam.externalId),
          teamStatsService.getTeamProfile(matchData.awayTeam.externalId),
        ]);
        const { analysis, markets } = buildMarkets({
          homeName: matchData.homeTeam.name,
          awayName: matchData.awayTeam.name,
          homeWinProb: serialized.homeWinProb,
          drawProb: serialized.drawProb,
          awayWinProb: serialized.awayWinProb,
          homeXg: serialized.expectedHomeGoals ?? 1.2,
          awayXg: serialized.expectedAwayGoals ?? 1.0,
          home,
          away,
        });
        full = { ...serialized, markets, analysis };
      }
    } catch (err) {
      logger.warn('No se pudieron construir los mercados:', err);
    }

    return this.applyGating(full, fixtureId, opts);
  }

  /** Límite gratis por día (predicciones completas distintas). */
  private readonly FREE_DAILY = 2;

  /**
   * Restringe el contenido premium (mercados + análisis) a usuarios premium.
   * Los usuarios free pueden desbloquear FREE_DAILY partidos completos por día.
   */
  private async applyGating(full: any, fixtureId: number, opts: { userId?: string; role?: string }) {
    const premium = opts.role === 'PREMIUM' || opts.role === 'ADMIN';
    if (premium) return { ...full, premium: true, locked: false };

    let allowed = false;
    let remaining = this.FREE_DAILY;

    if (opts.userId) {
      const user = await prisma.user.findUnique({
        where: { id: opts.userId },
        select: { freeViewsDate: true, freeViewsIds: true },
      });
      const today = new Date().toISOString().slice(0, 10);
      let ids = user?.freeViewsDate === today ? user?.freeViewsIds ?? [] : [];
      const key = String(fixtureId);
      if (ids.includes(key)) {
        allowed = true;
      } else if (ids.length < this.FREE_DAILY) {
        ids = [...ids, key];
        await prisma.user.update({ where: { id: opts.userId }, data: { freeViewsDate: today, freeViewsIds: ids } });
        allowed = true;
      }
      remaining = Math.max(0, this.FREE_DAILY - ids.length);
    }

    if (allowed) return { ...full, premium: false, locked: false, freeRemaining: remaining };

    // Bloqueado: ocultamos mercados y análisis (queda 1X2 + marcador básico).
    return { ...full, markets: [], analysis: null, premium: false, locked: true, freeRemaining: 0 };
  }

  /** Determina el resultado (enum) a partir de las 3 probabilidades. */
  private outcomeFromProbs(home: number, draw: number, away: number): PredictionOutcome {
    const max = Math.max(home, draw, away);
    if (max === home) return PredictionOutcome.HOME_WIN;
    if (max === draw) return PredictionOutcome.DRAW;
    return PredictionOutcome.AWAY_WIN;
  }

  /**
   * Parsea la predicción cruda de API-Football.
   * Es "válida" solo si trae datos reales (en el Mundial 2026 devuelve 33/33/33
   * y "No predictions available" porque la competencia aún no se juega).
   */
  private parseApiPrediction(raw: any): {
    valid: boolean;
    homeWinProb: number;
    drawProb: number;
    awayWinProb: number;
    advice: string | null;
    comparison: any;
  } {
    const empty = { valid: false, homeWinProb: 0, drawProb: 0, awayWinProb: 0, advice: null, comparison: null };
    const pct = raw?.predictions?.percent;
    if (!pct) return empty;

    const h = parseFloat(pct.home) || 0;
    const d = parseFloat(pct.draw) || 0;
    const a = parseFloat(pct.away) || 0;
    const total = h + d + a;
    const advice: string = fixMojibake(raw?.predictions?.advice) || '';
    const allEqual = pct.home === pct.draw && pct.draw === pct.away;

    if (total <= 0 || allEqual || !advice || advice === 'No predictions available') {
      return empty;
    }

    return {
      valid: true,
      homeWinProb: h / total,
      drawProb: d / total,
      awayWinProb: a / total,
      advice,
      comparison: raw?.comparison ?? null,
    };
  }

  /**
   * Convierte las cuotas 1X2 (Match Winner) de la primera casa de apuestas disponible
   * en probabilidades implícitas normalizadas (removiendo el margen/overround de la casa).
   * Devuelve null si el partido no tiene cuotas (frecuente en selecciones/amistosos).
   */
  private parseOdds(raw: any): Probs3 | null {
    try {
      const bookmakers = raw?.bookmakers;
      if (!Array.isArray(bookmakers)) return null;

      for (const bk of bookmakers) {
        const bet = (bk.bets || []).find((b: any) => b.name === 'Match Winner' || b.id === 1);
        if (!bet) continue;
        const values = bet.values || [];
        const homeOdd = parseFloat(values.find((v: any) => v.value === 'Home')?.odd);
        const drawOdd = parseFloat(values.find((v: any) => v.value === 'Draw')?.odd);
        const awayOdd = parseFloat(values.find((v: any) => v.value === 'Away')?.odd);
        if (!homeOdd || !drawOdd || !awayOdd) continue;

        const pHome = 1 / homeOdd;
        const pDraw = 1 / drawOdd;
        const pAway = 1 / awayOdd;
        const total = pHome + pDraw + pAway; // > 1 por el margen de la casa
        if (total <= 0) continue;
        return { home: pHome / total, draw: pDraw / total, away: pAway / total };
      }
      return null;
    } catch {
      return null;
    }
  }

  /** Promedio ponderado de las probabilidades de varias fuentes, normalizado solo entre las disponibles. */
  private weightedAverageProbs(sources: { name: string; w: number; p: Probs3 }[]): Probs3 {
    const totalW = sources.reduce((s, x) => s + (x.w > 0 ? x.w : 0), 0) || 1;
    return sources.reduce(
      (acc, s) => {
        const w = (s.w > 0 ? s.w : 0) / totalW;
        return { home: acc.home + w * s.p.home, draw: acc.draw + w * s.p.draw, away: acc.away + w * s.p.away };
      },
      { home: 0, draw: 0, away: 0 } as Probs3,
    );
  }

  /**
   * Ajuste acotado (±3 puntos porcentuales) a favor del equipo con menos bajas por lesión/suspensión.
   * Es una señal de calibración en el momento de predecir, no una feature de entrenamiento.
   */
  private computeInjuryAdjustment(homeInjuries: any[], awayInjuries: any[]): number {
    const h = Array.isArray(homeInjuries) ? homeInjuries.length : 0;
    const a = Array.isArray(awayInjuries) ? awayInjuries.length : 0;
    const diff = Math.max(-5, Math.min(5, a - h)); // más bajas rivales favorecen al local
    return diff * 0.006; // hasta ±0.03 con 5+ bajas de diferencia
  }

  private applyInjuryAdjustment(probs: Probs3, adj: number): Probs3 {
    if (!adj) return probs;
    const home = Math.max(0.01, probs.home + adj);
    const away = Math.max(0.01, probs.away - adj);
    const total = home + probs.draw + away;
    return { home: home / total, draw: probs.draw / total, away: away / total };
  }

  async getTodayPredictions() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    return prisma.prediction.findMany({
      where: { match: { kickoff: { gte: today, lt: tomorrow } } },
      include: { match: { include: { homeTeam: true, awayTeam: true, league: true } } },
      orderBy: { confidence: 'desc' },
    });
  }

  async getTopPredictions() {
    return prisma.prediction.findMany({
      where: { confidence: { gte: 0.35 } },
      include: { match: { include: { homeTeam: true, awayTeam: true, league: true } } },
      orderBy: { confidence: 'desc' },
      take: 10,
    });
  }

  /**
   * Resumen del Mundial 2026: partidos por grupo, cada uno con su predicción,
   * y una tabla proyectada de cada grupo según los resultados predichos.
   */
  async getWorldCupOverview() {
    const LEAGUE = 1;
    const SEASON = 2026;

    const [fixtures, standingsRaw] = await Promise.all([
      matchesService.getMatchesByLeagueSeason(LEAGUE, SEASON),
      apiFootballService.getStandings(LEAGUE, SEASON).catch(() => []),
    ]);

    // Mapa equipo -> grupo, y orden de grupos, desde standings
    const teamGroup = new Map<number, string>();
    const groupOrder: string[] = [];
    const stRoot: any = Array.isArray(standingsRaw) ? standingsRaw[0] : standingsRaw;
    const groups: any[] = stRoot?.league?.standings ?? [];
    for (const g of groups) {
      for (const row of g) {
        const gname = row.group || 'Grupo';
        // Primer grupo real gana: standings puede traer un grupo extra
        // (ranking de terceros) que reasignaría equipos por error.
        if (row.team?.id != null && !teamGroup.has(row.team.id)) {
          teamGroup.set(row.team.id, gname);
          if (!groupOrder.includes(gname)) groupOrder.push(gname);
        }
      }
    }

    // Predicciones guardadas para estos partidos
    const ids = (fixtures as any[]).map((f) => f.externalId).filter(Boolean);
    const preds = await prisma.prediction.findMany({
      where: { match: { externalId: { in: ids } } },
      include: { match: true },
      orderBy: { createdAt: 'desc' },
    });
    const predByExternal = new Map<number, any>();
    for (const p of preds) {
      const ext = (p as any).match?.externalId;
      if (ext != null && !predByExternal.has(ext)) predByExternal.set(ext, serializePrediction(p));
    }

    // Agrupar partidos por grupo
    const byGroup = new Map<string, any[]>();
    for (const f of fixtures as any[]) {
      const gname = teamGroup.get(f.homeTeam?.externalId) || teamGroup.get(f.awayTeam?.externalId) || 'Otros';
      const match = { ...f, prediction: predByExternal.get(f.externalId) ?? null };
      if (!byGroup.has(gname)) byGroup.set(gname, []);
      byGroup.get(gname)!.push(match);
    }

    // Construir respuesta con tabla proyectada por grupo
    const orderedNames = groupOrder.length ? groupOrder : Array.from(byGroup.keys());
    const result = orderedNames
      .filter((name) => byGroup.has(name))
      .map((name) => {
        const matches = (byGroup.get(name) || []).sort(
          (a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime(),
        );
        return { name, matches, table: this.projectGroupTable(matches) };
      });

    return { groups: result };
  }

  /** Calcula la tabla proyectada de un grupo a partir de los resultados predichos. */
  private projectGroupTable(matches: any[]) {
    const stats = new Map<string, any>();
    const ensure = (team: any) => {
      const key = String(team.externalId ?? team.id);
      if (!stats.has(key)) {
        stats.set(key, {
          team: { id: key, name: team.name, logo: team.logo },
          played: 0, won: 0, drawn: 0, lost: 0, gf: 0, ga: 0, points: 0,
        });
      }
      return stats.get(key);
    };

    for (const m of matches) {
      const pred = m.prediction;
      if (!pred) continue;
      const h = ensure(m.homeTeam);
      const a = ensure(m.awayTeam);
      const hg = pred.expectedHomeGoals ?? 0;
      const ag = pred.expectedAwayGoals ?? 0;
      h.played++; a.played++;
      h.gf += hg; h.ga += ag; a.gf += ag; a.ga += hg;
      if (pred.predictedOutcome === 'HOME_WIN') { h.points += 3; h.won++; a.lost++; }
      else if (pred.predictedOutcome === 'AWAY_WIN') { a.points += 3; a.won++; h.lost++; }
      else { h.points += 1; a.points += 1; h.drawn++; a.drawn++; }
    }

    return Array.from(stats.values())
      .map((s) => ({ ...s, gf: Math.round(s.gf * 10) / 10, ga: Math.round(s.ga * 10) / 10, gd: Math.round((s.gf - s.ga) * 10) / 10 }))
      .sort((x, y) => y.points - x.points || y.gd - x.gd || y.gf - x.gf);
  }

  /** Guarda en la BD el partido (con su liga y equipos) a partir del formato normalizado. */
  private async persistMatch(m: any) {
    let league = await prisma.league.findFirst({ where: { externalId: m.league.externalId } });
    if (!league) {
      league = await prisma.league.create({
        data: {
          externalId: m.league.externalId,
          name: m.league.name,
          country: m.league.country || '',
          logo: m.league.logo,
          season: m.league.season || new Date().getFullYear(),
        },
      });
    }

    const upsertTeam = (t: any) =>
      prisma.team.upsert({
        where: { externalId: t.externalId },
        create: { externalId: t.externalId, name: t.name, logo: t.logo },
        update: { logo: t.logo },
      });

    const [homeTeam, awayTeam] = await Promise.all([upsertTeam(m.homeTeam), upsertTeam(m.awayTeam)]);

    return prisma.match.upsert({
      where: { externalId: m.externalId },
      create: {
        externalId: m.externalId,
        leagueId: league.id,
        homeTeamId: homeTeam.id,
        awayTeamId: awayTeam.id,
        kickoff: m.startTime ? new Date(m.startTime) : new Date(),
        status: m.status,
        homeScore: m.homeScore,
        awayScore: m.awayScore,
        minute: m.minute,
      },
      update: {
        status: m.status,
        homeScore: m.homeScore,
        awayScore: m.awayScore,
        minute: m.minute,
      },
    });
  }

  /**
   * Análisis avanzado (Premium): forma reciente, tendencias de cada equipo, historial
   * directo y cómo se construyó el pronóstico (modelo / API / mercado).
   * Las llamadas al API son las mismas que usa la predicción y quedan en caché 6 h.
   */
  async getAdvancedPrediction(fixtureId: number) {
    const match = await matchesService.getMatchById(fixtureId);
    if (!match) return null;
    const homeId = match.homeTeam.externalId;
    const awayId = match.awayTeam.externalId;

    const [base, homeLast, awayLast, h2hRaw] = await Promise.all([
      this.getPredictionForMatch(fixtureId).catch(() => null),
      apiFootballService.getTeamLastMatches(homeId, 15).catch(() => []),
      apiFootballService.getTeamLastMatches(awayId, 15).catch(() => []),
      apiFootballService.getHeadToHead(homeId, awayId).catch(() => []),
    ]);

    const byDateDesc = (arr: any) =>
      (Array.isArray(arr) ? arr : [])
        .filter((f: any) => f?.goals?.home != null && f?.goals?.away != null)
        .sort((a: any, b: any) => new Date(b.fixture?.date).getTime() - new Date(a.fixture?.date).getTime());

    const homeMatches = byDateDesc(homeLast).slice(0, 10);
    const awayMatches = byDateDesc(awayLast).slice(0, 10);
    const h2h = byDateDesc(h2hRaw).slice(0, 5);

    const serialized = base ? serializePrediction(base) : null;
    return {
      fixtureId,
      form: { home: teamForm(homeMatches, homeId).slice(0, 5), away: teamForm(awayMatches, awayId).slice(0, 5) },
      trends: { home: teamTrends(homeMatches, homeId), away: teamTrends(awayMatches, awayId) },
      h2h: headToHead(h2h, homeId, awayId),
      sources: serialized?.sources ?? null,
      expectedGoals: serialized
        ? { home: serialized.expectedHomeGoals, away: serialized.expectedAwayGoals, mostLikelyScore: serialized.mostLikelyScore }
        : null,
    };
  }

  async getTrends() {
    const last7Days = new Date();
    last7Days.setDate(last7Days.getDate() - 7);

    const predictions = await prisma.prediction.findMany({
      where: { createdAt: { gte: last7Days }, wasCorrect: { not: null } },
    });

    const total = predictions.length;
    const correct = predictions.filter((p) => p.wasCorrect).length;

    return {
      accuracy7Days: total > 0 ? correct / total : 0,
      totalPredictions: total,
      correctPredictions: correct,
      avgConfidence: total > 0 ? predictions.reduce((s, p) => s + p.confidence, 0) / total : 0,
    };
  }
}

export const predictionsService = new PredictionsService();

// ── Helpers del análisis avanzado ─────────────────────────────────────────────

function teamForm(fixtures: any[], teamId: number) {
  return fixtures.map((f) => {
    const isHome = f.teams?.home?.id === teamId;
    const gf = isHome ? f.goals.home : f.goals.away;
    const ga = isHome ? f.goals.away : f.goals.home;
    const opp = isHome ? f.teams?.away : f.teams?.home;
    return {
      result: gf > ga ? 'W' : gf === ga ? 'D' : 'L',
      goalsFor: gf,
      goalsAgainst: ga,
      home: isHome,
      opponent: fixMojibake(opp?.name) ?? '',
      opponentLogo: opp?.logo ?? null,
      date: f.fixture?.date ?? null,
    };
  });
}

function teamTrends(fixtures: any[], teamId: number) {
  const n = fixtures.length;
  if (n === 0) return null;
  let gf = 0, ga = 0, over25 = 0, btts = 0, clean = 0, blank = 0, wins = 0;
  for (const m of teamForm(fixtures, teamId)) {
    gf += m.goalsFor;
    ga += m.goalsAgainst;
    if (m.goalsFor + m.goalsAgainst >= 3) over25++;
    if (m.goalsFor > 0 && m.goalsAgainst > 0) btts++;
    if (m.goalsAgainst === 0) clean++;
    if (m.goalsFor === 0) blank++;
    if (m.result === 'W') wins++;
  }
  const pct = (x: number) => x / n;
  return {
    matches: n,
    avgGoalsFor: gf / n,
    avgGoalsAgainst: ga / n,
    over25: pct(over25),
    btts: pct(btts),
    cleanSheets: pct(clean),
    failedToScore: pct(blank),
    wins: pct(wins),
  };
}

function headToHead(fixtures: any[], homeId: number, awayId: number) {
  let homeWins = 0, draws = 0, awayWins = 0;
  const matches = fixtures.map((f) => {
    const hg = f.goals.home, ag = f.goals.away;
    const winnerId = hg > ag ? f.teams?.home?.id : ag > hg ? f.teams?.away?.id : null;
    if (winnerId == null) draws++;
    else if (winnerId === homeId) homeWins++;
    else if (winnerId === awayId) awayWins++;
    return {
      date: f.fixture?.date ?? null,
      home: fixMojibake(f.teams?.home?.name) ?? '',
      away: fixMojibake(f.teams?.away?.name) ?? '',
      homeGoals: hg,
      awayGoals: ag,
    };
  });
  return { matches, homeWins, draws, awayWins };
}
