import axios, { AxiosInstance } from 'axios';
import { config } from '../config';
import { cacheService } from './cache.service';
import { logger } from '../utils/logger';

class APIFootballService {
  private client: AxiosInstance;

  constructor() {
    this.client = axios.create({
      baseURL: config.apis.football.base,
      headers: {
        'x-rapidapi-key': config.apis.football.key,
        'x-rapidapi-host': 'v3.football.api-sports.io',
      },
      timeout: 15000,
    });

    this.client.interceptors.response.use(
      (r) => r,
      (err) => {
        logger.error('API-Football error:', { status: err.response?.status, message: err.message });
        throw err;
      }
    );
  }

  // Cuota diaria según los headers que devuelve API-Football en cada respuesta.
  private quota: { remaining: number | null; limit: number | null; updatedAt: string | null } = {
    remaining: null, limit: null, updatedAt: null,
  };
  private lowQuotaWarned = false;

  getQuota() {
    return { ...this.quota, reserve: config.apiQuota.reserve, low: this.isQuotaLow() };
  }

  /** true si quedan menos llamadas que la reserva configurada (API_QUOTA_RESERVE). */
  isQuotaLow(): boolean {
    return this.quota.remaining != null && this.quota.remaining < config.apiQuota.reserve;
  }

  private trackQuota(headers: Record<string, any>) {
    const remaining = parseInt(headers['x-ratelimit-requests-remaining']);
    const limit = parseInt(headers['x-ratelimit-requests-limit']);
    if (isNaN(remaining)) return;
    this.quota = { remaining, limit: isNaN(limit) ? this.quota.limit : limit, updatedAt: new Date().toISOString() };

    if (this.isQuotaLow() && !this.lowQuotaWarned) {
      logger.warn(`⚠️  API-Football: quedan ${remaining} llamadas hoy (reserva ${config.apiQuota.reserve}). Se pausan las predicciones automáticas.`);
      this.lowQuotaWarned = true;
    } else if (!this.isQuotaLow()) {
      this.lowQuotaWarned = false; // la cuota se reinició (nuevo día)
    }
  }

  // Peticiones en curso: si llegan dos iguales a la vez (antes de que la caché se llene),
  // la segunda espera a la primera en vez de gastar otra llamada.
  private inFlight = new Map<string, Promise<unknown>>();

  private async get<T>(endpoint: string, params: Record<string, unknown> = {}, ttl?: number): Promise<T> {
    const cacheKey = `api-football:${endpoint}:${JSON.stringify(params)}`;
    const cached = await cacheService.get<T>(cacheKey);
    if (cached) return cached;

    const pending = this.inFlight.get(cacheKey);
    if (pending) return pending as Promise<T>;

    const request = this.fetch<T>(endpoint, params, cacheKey, ttl).finally(() => this.inFlight.delete(cacheKey));
    this.inFlight.set(cacheKey, request);
    return request;
  }

  private async fetch<T>(endpoint: string, params: Record<string, unknown>, cacheKey: string, ttl?: number): Promise<T> {
    const { data, headers } = await this.client.get(endpoint, { params });
    this.trackQuota(headers as Record<string, any>);

    // API-Football responde 200 aunque falle (cuenta suspendida, cuota agotada, parámetro inválido):
    // el detalle viene en "errors". No cachear ese resultado vacío y avisar en el log.
    const errors = data?.errors;
    const hasErrors = Array.isArray(errors) ? errors.length > 0 : errors && Object.keys(errors).length > 0;
    if (hasErrors) {
      logger.error(`API-Football ${endpoint} respondió con error:`, errors);
      throw new Error(`API-Football error: ${JSON.stringify(errors)}`);
    }

    const result = data.response as T;

    if (ttl) await cacheService.set(cacheKey, result, ttl);
    return result;
  }

  async getLiveMatches() {
    return this.get<unknown[]>('/fixtures', { live: 'all' }, config.cache.ttl.liveMatches);
  }

  async getFixturesByDate(date: string) {
    return this.get<unknown[]>('/fixtures', { date }, config.cache.ttl.fixtures);
  }

  async getFixturesByLeagueSeason(leagueId: number, season: number) {
    return this.get<unknown[]>('/fixtures', { league: leagueId, season }, config.cache.ttl.fixtures);
  }

  async getFixtureById(fixtureId: number) {
    return this.get<unknown[]>('/fixtures', { id: fixtureId }, config.cache.ttl.fixtures);
  }

  async getFixtureStatistics(fixtureId: number) {
    return this.get<unknown[]>('/fixtures/statistics', { fixture: fixtureId }, config.cache.ttl.fixtures);
  }

  async getFixtureEvents(fixtureId: number) {
    return this.get<unknown[]>('/fixtures/events', { fixture: fixtureId }, config.cache.ttl.liveMatches);
  }

  async getFixtureLineups(fixtureId: number) {
    return this.get<unknown[]>('/fixtures/lineups', { fixture: fixtureId }, config.cache.ttl.fixtures);
  }

  async getHeadToHead(team1: number, team2: number) {
    return this.get<unknown[]>('/fixtures/headtohead', { h2h: `${team1}-${team2}`, last: 20 }, config.cache.ttl.teamStats);
  }

  /** Predicción propia de API-Football para un partido (incluye comparativas). */
  async getApiPredictions(fixtureId: number) {
    const res = await this.get<unknown[]>('/predictions', { fixture: fixtureId }, config.cache.ttl.predictions);
    return Array.isArray(res) && res.length > 0 ? res[0] : null;
  }

  /** Cuotas de casas de apuestas para un partido (para calibrar/ensamblar con nuestra predicción). */
  async getOdds(fixtureId: number) {
    const res = await this.get<unknown[]>('/odds', { fixture: fixtureId }, config.cache.ttl.odds);
    return Array.isArray(res) && res.length > 0 ? res[0] : null;
  }

  async getLeagues(params: Record<string, unknown> = {}) {
    return this.get<unknown[]>('/leagues', { current: true, ...params }, config.cache.ttl.leagues);
  }

  async getStandings(leagueId: number, season: number) {
    return this.get<unknown[]>('/standings', { league: leagueId, season }, config.cache.ttl.standings);
  }

  async getTeamById(teamId: number) {
    return this.get<unknown[]>('/teams', { id: teamId }, config.cache.ttl.teamStats);
  }

  async getTeamStatistics(teamId: number, leagueId: number, season: number) {
    return this.get<unknown>('/teams/statistics', { team: teamId, league: leagueId, season }, config.cache.ttl.teamStats);
  }

  async getTeamLastMatches(teamId: number, count = 10) {
    return this.get<unknown[]>('/fixtures', { team: teamId, last: count, status: 'FT' }, config.cache.ttl.teamStats);
  }

  async getTopScorers(leagueId: number, season: number) {
    return this.get<unknown[]>('/players/topscorers', { league: leagueId, season }, config.cache.ttl.teamStats);
  }

  /** Bajas (lesiones/sanciones) de AMBOS equipos para un partido concreto: 1 sola llamada. */
  async getFixtureInjuries(fixtureId: number) {
    return this.get<unknown[]>('/injuries', { fixture: fixtureId }, config.cache.ttl.teamStats);
  }

  async getPlayerInjuries(teamId: number) {
    return this.get<unknown[]>('/injuries', { team: teamId }, config.cache.ttl.teamStats);
  }

  async getSquad(teamId: number) {
    return this.get<unknown[]>('/players/squads', { team: teamId }, config.cache.ttl.teamStats);
  }
}

export const apiFootballService = new APIFootballService();
