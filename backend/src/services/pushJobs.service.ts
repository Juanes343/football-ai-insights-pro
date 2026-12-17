import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { pushService, PushMessage } from './push.service';

/**
 * Trabajos de notificaciones push. Solo leen la BD: no gastan cuota de API-Football.
 *  - Equipos favoritos: aviso ~1 h antes del partido, con la lectura de la IA.
 *  - Resumen diario (9:00 Colombia): partidos con confianza alta + aciertos de ayer.
 */

const HIGH_CONFIDENCE = 0.55;
const DAILY_HOUR_UTC = 14; // 9:00 en Colombia (UTC-5)

const pct = (x: number) => `${Math.round(x * 100)}%`;

function leaning(p: { predictedOutcome: string }, home: string, away: string) {
  if (p.predictedOutcome === 'HOME_WIN') return home;
  if (p.predictedOutcome === 'AWAY_WIN') return away;
  return 'el empate';
}

/** Aviso a quien sigue a alguno de los dos equipos, entre 45 y 75 min antes del inicio. */
export async function runFavoriteKickoffAlerts(): Promise<void> {
  const now = Date.now();
  const matches = await prisma.match.findMany({
    where: {
      status: 'SCHEDULED',
      kickoff: { gte: new Date(now + 45 * 60_000), lte: new Date(now + 75 * 60_000) },
      OR: [{ homeTeam: { favoriteTeams: { some: {} } } }, { awayTeam: { favoriteTeams: { some: {} } } }],
    },
    include: { homeTeam: true, awayTeam: true, predictions: { orderBy: { createdAt: 'desc' }, take: 1 } },
  });
  if (!matches.length) return;

  const messages: PushMessage[] = [];
  for (const m of matches) {
    const fans = await prisma.favoriteTeam.findMany({
      where: { teamId: { in: [m.homeTeamId, m.awayTeamId] } },
      select: { userId: true },
    });
    const userIds = [...new Set(fans.map((f) => f.userId))];
    if (!userIds.length) continue;
    const tokens = await prisma.pushToken.findMany({ where: { userId: { in: userIds } } });

    const p = m.predictions[0];
    const prob = p ? Math.max(p.homeWinProb, p.drawProb, p.awayWinProb) : null;
    const body = p && prob != null
      ? `La IA se inclina por ${leaning(p, m.homeTeam.name, m.awayTeam.name)} (${pct(prob)}). Mira el análisis completo.`
      : 'Mira el análisis del partido en ProSoccer AI.';

    for (const t of tokens) {
      // Una sola vez por partido y dispositivo, aunque la ventana se repita en dos pasadas.
      if (!(await pushService.claim(`fav:${m.id}:${t.token}`))) continue;
      messages.push({
        to: t.token,
        title: `⚽ ${m.homeTeam.name} vs ${m.awayTeam.name} en 1 hora`,
        body,
        data: { url: `/match/${m.externalId}` },
      });
    }
  }
  if (messages.length) {
    const sent = await pushService.send(messages);
    logger.info(`Push favoritos: ${sent}/${messages.length} enviados`);
  }
}

/** Resumen diario para todos los dispositivos (una vez al día). */
export async function runDailyDigest(): Promise<void> {
  const now = new Date();
  if (now.getUTCHours() !== DAILY_HOUR_UTC) return;
  const day = now.toISOString().slice(0, 10);

  const upcoming = await prisma.prediction.findMany({
    where: {
      confidence: { gte: HIGH_CONFIDENCE },
      match: { status: 'SCHEDULED', kickoff: { gte: now, lte: new Date(now.getTime() + 18 * 3_600_000) } },
    },
    include: { match: { include: { homeTeam: true, awayTeam: true } } },
    orderBy: { confidence: 'desc' },
  });
  // Una predicción por partido (la más confiable)
  const seen = new Set<string>();
  const picks = upcoming.filter((p) => !seen.has(p.matchId) && seen.add(p.matchId));
  if (!picks.length) return;
  if (!(await pushService.claim(`daily:${day}`))) return;

  const yStart = new Date(`${day}T00:00:00Z`);
  yStart.setUTCDate(yStart.getUTCDate() - 1);
  const yEnd = new Date(`${day}T00:00:00Z`);
  const evaluated = await prisma.prediction.findMany({
    where: { wasCorrect: { not: null }, match: { kickoff: { gte: yStart, lt: yEnd } } },
    select: { matchId: true, wasCorrect: true },
    orderBy: { createdAt: 'desc' },
  });
  const ySeen = new Set<string>();
  const yRows = evaluated.filter((p) => !ySeen.has(p.matchId) && ySeen.add(p.matchId));
  const yCorrect = yRows.filter((p) => p.wasCorrect).length;
  const yesterday = yRows.length >= 5 && yCorrect / yRows.length >= 0.6 ? ` Ayer acertamos ${yCorrect} de ${yRows.length}.` : '';

  const top = picks[0];
  const home = top.match.homeTeam.name;
  const away = top.match.awayTeam.name;
  const body =
    `${picks.length === 1 ? 'Hoy hay 1 partido' : `Hoy hay ${picks.length} partidos`} con confianza alta. ` +
    `Destacado: ${home} vs ${away} (${pct(top.confidence)} ${leaning(top, home, away)}).${yesterday}`;

  const tokens = await prisma.pushToken.findMany({ select: { token: true } });
  const messages = tokens.map((t) => ({
    to: t.token,
    title: '🔥 Pronósticos del día',
    body,
    data: { url: `/match/${top.match.externalId}` },
  }));
  const sent = await pushService.send(messages);
  logger.info(`Push diario: ${sent}/${messages.length} enviados`);
}

/** Limpia registros de envío viejos (ya no hacen falta para evitar duplicados). */
export async function cleanupPushLogs(): Promise<void> {
  await prisma.pushLog.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 7 * 24 * 3_600_000) } } });
}
