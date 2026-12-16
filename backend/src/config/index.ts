import dotenv from 'dotenv';
dotenv.config();

export const config = {
  app: {
    name: process.env.APP_NAME || 'Football AI Insights Pro',
    env: process.env.NODE_ENV || 'development',
    port: parseInt(process.env.PORT || '4000'),
    url: process.env.APP_URL || 'http://localhost:4000',
    frontendUrl: process.env.FRONTEND_URL || 'http://localhost:3000',
    // Lista de orígenes permitidos por CORS (separados por coma).
    // Ej: "https://miapp.vercel.app,https://www.midominio.com"
    corsOrigins: (process.env.CORS_ORIGINS || process.env.FRONTEND_URL || 'http://localhost:3000')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
  },
  db: {
    url: process.env.DATABASE_URL!,
  },
  redis: {
    // Redis es opcional: si no hay REDIS_URL la app funciona sin caché.
    enabled: !!process.env.REDIS_URL,
    url: process.env.REDIS_URL || 'redis://localhost:6379',
    password: process.env.REDIS_PASSWORD,
  },
  jwt: {
    secret: process.env.JWT_SECRET || 'fallback_secret_change_in_prod',
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
    refreshSecret: process.env.JWT_REFRESH_SECRET || 'fallback_refresh_secret',
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '30d',
  },
  apis: {
    football: {
      key: process.env.API_FOOTBALL_KEY || '',
      base: process.env.API_FOOTBALL_BASE || 'https://v3.football.api-sports.io',
    },
    footballData: {
      key: process.env.FOOTBALL_DATA_KEY || '',
      base: process.env.FOOTBALL_DATA_BASE || 'https://api.football-data.org/v4',
    },
    sportsDb: {
      key: process.env.THE_SPORTS_DB_KEY || '3',
      base: process.env.THE_SPORTS_DB_BASE || 'https://www.thesportsdb.com/api/v1/json',
    },
  },
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    callbackUrl: process.env.GOOGLE_CALLBACK_URL || 'http://localhost:4000/api/auth/google/callback',
  },
  email: {
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: parseInt(process.env.SMTP_PORT || '587'),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.EMAIL_FROM || 'Football AI Insights Pro <noreply@example.com>',
  },
  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY || '',
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',
    premiumPriceId: process.env.STRIPE_PREMIUM_PRICE_ID || '',
  },
  aiService: {
    url: process.env.AI_SERVICE_URL || 'http://localhost:8000',
    token: process.env.AI_SERVICE_TOKEN || 'internal_token',
    // 'local' (por defecto): Poisson + Elo calculado dentro del backend, sin llamar al AI Service.
    // 'remote': usa el AI Service en Python (necesario solo si se activa XGBoost con MODEL_BLEND_WEIGHT > 0).
    mode: (process.env.AI_SERVICE_MODE === 'remote' ? 'remote' : 'local') as 'local' | 'remote',
  },
  cache: {
    ttl: {
      liveMatches: 60,       // 60 seconds (antes 30s: cada consulta en vivo gasta 1 llamada del API)
      fixtures: 300,         // 5 minutes
      standings: 900,        // 15 minutes
      teamStats: 21600,      // 6 hours (forma, H2H, bajas: solo cambian cuando el equipo juega)
      predictions: 3600,     // 1 hour
      leagues: 86400,        // 24 hours
      odds: 1800,            // 30 minutes (las cuotas cambian más rápido que una predicción cacheada)
    },
  },
  // Control del consumo de API-Football (plan Pro: 7.500 llamadas/día).
  apiQuota: {
    // Si quedan menos llamadas que esta reserva, se pausan los procesos no esenciales
    // (generación automática de predicciones) para no quedarse sin cuota.
    reserve: parseInt(process.env.API_QUOTA_RESERVE || '1000'),
  },
  // Ligas (externalId de API-Football) para las que se generan predicciones automáticas.
  // Las demás ligas siguen visibles y se predicen solo si un usuario abre el partido.
  // Se puede sobrescribir con PREDICTION_LEAGUES="39,140,..." sin tocar código.
  predictionLeagues: (process.env.PREDICTION_LEAGUES ||
    [
      1, 2, 3, 848, 5, 4, 9, 15,          // Mundial, Champions, Europa, Conference, Nations, Euro, Copa América, Mundial de Clubes
      39, 140, 135, 78, 61, 94, 88,       // Inglaterra, España, Italia, Alemania, Francia, Portugal, Países Bajos
      239, 128, 71, 262, 253,             // Colombia, Argentina, Brasil, México, MLS
      13, 11, 34,                         // Libertadores, Sudamericana, Eliminatorias Conmebol
    ].join(','))
    .split(',')
    .map((s) => parseInt(s.trim()))
    .filter((n) => !isNaN(n)),
  // Mínimo de partidos con predicción en las próximas 24h. Si las ligas destacadas no
  // alcanzan (ej. parones), se completa con otras ligas hasta este número.
  minDailyPredictions: parseInt(process.env.MIN_DAILY_PREDICTIONS || '15'),
  // Pesos del ensamblaje de predicciones (ver predictions.service.ts). Se normalizan solo entre
  // las fuentes disponibles para cada partido (ej. si no hay odds, se reparte entre api/model).
  ensemble: {
    weightApi: parseFloat(process.env.ENSEMBLE_WEIGHT_API || '0.4'),
    weightModel: parseFloat(process.env.ENSEMBLE_WEIGHT_MODEL || '0.4'),
    weightMarket: parseFloat(process.env.ENSEMBLE_WEIGHT_MARKET || '0.2'),
  },
};
