import { matchesService } from './matches.service';
import { predictionsService } from './predictions.service';
import { aiService } from './ai.service';
import { runFavoriteKickoffAlerts, runDailyDigest, cleanupPushLogs } from './pushJobs.service';
import { emitMatchUpdate, emitGoal, emitMatchStatus, emitStandingsUpdate, connectedClients } from './websocket.service';
import { apiFootballService } from './apiFootball.service';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { config } from '../config';
import { MatchStatus } from '@prisma/client';

// Interval references for cleanup
const intervals: ReturnType<typeof setInterval>[] = [];

const isoDate = (d: Date) => d.toISOString().split('T')[0];

export function startSchedulers() {
  // ── Mantener despierto el AI Service (solo en AI_SERVICE_MODE=remote; en 'local' no hace nada) ──
  // Solo GET /health: no gasta cuota de API-Football. Sin esto, la primera predicción tras
  // un rato sin uso cae en timeout y se guardaba el respaldo fijo en vez del modelo.
  aiService.ping();
  intervals.push(setInterval(() => { aiService.ping(); }, 10 * 60_000));

  // ── Live match updates every 60s, solo si hay alguien conectado por WebSocket ──
  // (antes: cada 30s las 24h ≈ 2.880 llamadas/día aunque nadie estuviera mirando)
  intervals.push(
    setInterval(async () => {
      if (connectedClients() === 0) return;
      try {
        const liveMatches = await matchesService.getLiveMatches();
        for (const match of liveMatches as any[]) {
          emitMatchUpdate(match.id, match);
        }
      } catch (err) {
        logger.error('Live match scheduler error:', err);
      }
    }, 60_000)
  );

  // ── Sync today's fixtures every 5 min (y los de mañana cada 30 min) ──
  // Mañana (UTC) se sincroniza para poder predecir con anticipación los partidos de la
  // noche en América, que en UTC ya caen al día siguiente.
  let syncTick = 0;
  intervals.push(
    setInterval(async () => {
      try {
        const now = new Date();
        const fixtures = await matchesService.getMatchesByDate(isoDate(now));
        await upsertMatchesFromAPI(fixtures as any[]);

        if (syncTick++ % 6 === 0) {
          const tomorrow = new Date(now.getTime() + 24 * 3_600_000);
          const next = await matchesService.getMatchesByDate(isoDate(tomorrow));
          await upsertMatchesFromAPI(next as any[]);
        }
      } catch (err) {
        logger.error('Fixture sync scheduler error:', err);
      }
    }, 300_000)
  );

  // ── Generate predictions for upcoming matches every hour ──
  // Solo ligas destacadas (config.predictionLeagues), solo partidos que aún no tienen
  // predicción, y se pausa si la cuota diaria del API está por debajo de la reserva.
  intervals.push(
    setInterval(async () => {
      if (apiFootballService.isQuotaLow()) {
        logger.warn('Prediction scheduler en pausa: cuota de API-Football baja', apiFootballService.getQuota());
        return;
      }
      try {
        const window = {
          status: { in: [MatchStatus.SCHEDULED] },
          kickoff: { gte: new Date(), lte: new Date(Date.now() + 24 * 60 * 60 * 1000) },
        };
        const featured = await prisma.match.findMany({
          where: { ...window, league: { externalId: { in: config.predictionLeagues } }, predictions: { none: {} } },
          orderBy: { kickoff: 'asc' },
          take: 20,
        });

        // Días sin ligas destacadas: completar con otras ligas hasta un mínimo diario
        // (config.minDailyPredictions) para que el Panel no quede vacío, con gasto acotado.
        const alreadyPredicted = await prisma.match.count({ where: { ...window, predictions: { some: {} } } });
        const missing = Math.max(0, config.minDailyPredictions - alreadyPredicted - featured.length);
        const others = missing > 0
          ? await prisma.match.findMany({
              where: { ...window, league: { externalId: { notIn: config.predictionLeagues } }, predictions: { none: {} } },
              orderBy: { kickoff: 'asc' },
              take: missing,
            })
          : [];
        const upcoming = [...featured, ...others];
        let done = 0;
        for (const match of upcoming) {
          if (apiFootballService.isQuotaLow()) break;
          await predictionsService.getPredictionForMatch(match.externalId);
          done++;
        }
        logger.info(`Predicciones automáticas: ${done}/${upcoming.length} (destacadas ${featured.length}, otras ${others.length})`, {
          quotaRemaining: apiFootballService.getQuota().remaining,
        });
      } catch (err) {
        logger.error('Prediction scheduler error:', err);
      }
    }, 3_600_000)
  );

  // ── Notificaciones push cada 15 min (solo BD, sin cuota de API-Football) ──
  let pushTick = 0;
  intervals.push(
    setInterval(async () => {
      try {
        await runFavoriteKickoffAlerts();
        await runDailyDigest();
        if (pushTick++ % 96 === 0) await cleanupPushLogs(); // ~1 vez al día
      } catch (err) {
        logger.error('Push scheduler error:', err);
      }
    }, 15 * 60_000)
  );

  // ── Update prediction results every 6 hours ───────────────
  intervals.push(
    setInterval(async () => {
      try {
        await updateFinishedMatchPredictions();
      } catch (err) {
        logger.error('Prediction result update error:', err);
      }
    }, 6 * 3_600_000)
  );

  // Nota: no hay reentrenamiento automático. En Render (plan gratis) el disco es efímero
  // (un modelo reentrenado se pierde al reiniciar) y el timer se reinicia en cada deploy.
  // Se entrena en local con `python train_model.py` y se sube models_saved/ al repo.

  logger.info(`Started ${intervals.length} background schedulers`);
}

async function upsertMatchesFromAPI(fixtures: any[]) {
  // 'fixtures' ya viene normalizado por matchesService (formato plano del frontend).
  for (const f of fixtures) {
    if (!f.externalId) continue;
    try {
      // Find or create league
      let league = await prisma.league.findFirst({ where: { externalId: f.league.externalId } });
      if (!league) {
        league = await prisma.league.create({
          data: {
            externalId: f.league.externalId, name: f.league.name, country: f.league.country,
            logo: f.league.logo, season: f.league.season || new Date().getFullYear(),
          },
        });
      }

      // Find or create teams
      const upsertTeam = async (t: any) => {
        return prisma.team.upsert({
          where: { externalId: t.externalId },
          create: { externalId: t.externalId, name: t.name, logo: t.logo },
          update: { logo: t.logo },
        });
      };

      const [homeTeam, awayTeam] = await Promise.all([upsertTeam(f.homeTeam), upsertTeam(f.awayTeam)]);

      // Upsert match
      await prisma.match.upsert({
        where: { externalId: f.externalId },
        create: {
          externalId: f.externalId, leagueId: league.id,
          homeTeamId: homeTeam.id, awayTeamId: awayTeam.id,
          kickoff: new Date(f.startTime),
          status: f.status as MatchStatus,
          homeScore: f.homeScore, awayScore: f.awayScore,
          minute: f.minute,
        },
        update: {
          status: f.status as MatchStatus,
          homeScore: f.homeScore, awayScore: f.awayScore,
          minute: f.minute,
        },
      });
    } catch (err) {
      logger.debug('Match upsert error:', err);
    }
  }
}

// Máximo de partidos por corrida (cada 6h) a los que se les piden estadísticas al API.
const STATS_PER_RUN = 40;

async function updateFinishedMatchPredictions() {
  // Solo partidos terminados que aún tienen predicciones sin evaluar (antes se cargaban
  // todos los partidos terminados de la BD en cada corrida).
  const finished = await prisma.match.findMany({
    where: { status: MatchStatus.FINISHED, predictions: { some: { wasCorrect: null } } },
    include: { predictions: { where: { wasCorrect: null } } },
  });

  for (const match of finished) {
    for (const pred of match.predictions) {
      if (match.homeScore === null || match.awayScore === null) continue;

      let actualOutcome: string;
      if (match.homeScore > match.awayScore) actualOutcome = 'HOME_WIN';
      else if (match.homeScore === match.awayScore) actualOutcome = 'DRAW';
      else actualOutcome = 'AWAY_WIN';

      const wasCorrect = pred.predictedOutcome === actualOutcome;
      await aiService.updatePredictionResult(pred.id, actualOutcome, wasCorrect);
    }
  }

  // Guardar estadísticas avanzadas (una sola vez por partido) para construir histórico propio.
  // Acotado para no agotar la cuota: solo partidos con predicción, terminados en los últimos
  // 3 días, máximo STATS_PER_RUN por corrida (1 llamada al API cada uno).
  if (apiFootballService.isQuotaLow()) return;
  const needStats = await prisma.match.findMany({
    where: {
      status: MatchStatus.FINISHED,
      statistics: null,
      predictions: { some: {} },
      kickoff: { gte: new Date(Date.now() - 3 * 24 * 3_600_000) },
    },
    orderBy: { kickoff: 'desc' },
    take: STATS_PER_RUN,
  });
  for (const match of needStats) {
    if (apiFootballService.isQuotaLow()) break;
    await persistMatchStatistics(match.id, match.externalId);
  }
}

/** Número parseado desde un string tipo "54%" o "12"; null si no es numérico. */
function num(v: string | null | undefined): number | null {
  if (v == null) return null;
  const n = parseFloat(String(v).replace('%', ''));
  return isNaN(n) ? null : n;
}

async function persistMatchStatistics(matchId: string, externalId: number) {
  try {
    const stats = (await matchesService.getMatchStatistics(externalId)) as
      { type: string; homeValue: string | null; awayValue: string | null }[];
    if (!Array.isArray(stats) || stats.length === 0) return;

    const find = (type: string) => stats.find((s) => s.type === type);
    const pair = (type: string) => {
      const s = find(type);
      return { home: num(s?.homeValue), away: num(s?.awayValue) };
    };

    const possession = pair('Ball Possession');
    const shotsTotal = pair('Total Shots');
    const shotsOnGoal = pair('Shots on Goal');
    const corners = pair('Corner Kicks');
    const fouls = pair('Fouls');
    const yellow = pair('Yellow Cards');
    const red = pair('Red Cards');
    const offsides = pair('Offsides');
    const passes = pair('Total passes');
    const passAccuracy = pair('Passes %');
    const xg = pair('expected_goals');

    await prisma.matchStatistic.create({
      data: {
        matchId,
        homePossession: possession.home, awayPossession: possession.away,
        homeShotsTotal: shotsTotal.home, awayShotsTotal: shotsTotal.away,
        homeShotsOnGoal: shotsOnGoal.home, awayShotsOnGoal: shotsOnGoal.away,
        homeCorners: corners.home, awayCorners: corners.away,
        homeFouls: fouls.home, awayFouls: fouls.away,
        homeYellow: yellow.home, awayYellow: yellow.away,
        homeRed: red.home, awayRed: red.away,
        homeXg: xg.home, awayXg: xg.away,
        homeOffsides: offsides.home, awayOffsides: offsides.away,
        homePasses: passes.home, awayPasses: passes.away,
        homePassAccuracy: passAccuracy.home, awayPassAccuracy: passAccuracy.away,
        rawStats: stats as any,
      },
    });
  } catch (err) {
    logger.debug(`No se pudieron guardar estadísticas del partido ${externalId}:`, err);
  }
}
