"""
Fase 4 (opcional, NO se ejecuta automáticamente): backfill de estadísticas
avanzadas de partido (posesión, tiros, córners) para el histórico usado en
entrenamiento, vía /fixtures/statistics de API-Football.

Por qué es un script separado y no parte de train_model.py:
- Cuesta ~1 llamada API extra POR PARTIDO histórico (train_model.py hoy solo
  hace 1 llamada por competición-temporada). Con las ~22 competición-temporada
  configuradas en COMPETITIONS, son miles de partidos → miles de llamadas.
- Con throttling responsable (~0.3-0.5s entre llamadas) puede tardar
  20-35 minutos y consumir una porción notable de la cuota diaria del plan.
- Por eso NO se corre solo: hay que decidir ejecutarlo a propósito.

Qué hace:
1. Descarga los mismos fixtures que train_model.py (COMPETITIONS).
2. Para cada partido finalizado, pide /fixtures/statistics (si no está ya
   en el caché de disco) y extrae posesión/tiros/tiros al arco/córners por
   equipo, con el mismo mapeo de "type" que usa teamStats.service.ts.
3. Guarda todo en data/fixture_stats_cache.json (clave = fixtureId), para
   que reintentos o corridas futuras no repitan llamadas ya hechas.
4. Reintenta con backoff creciente ante 429 (rate limit) o 5xx.

Este caché queda listo para que una futura versión de train_model.py lo
cargue y lo pase como homeTeamStats/awayTeamStats a build_features(), en
vez de None (que es lo que usa hoy el entrenamiento, ver train_model.py).

Uso (cuando decidas correrlo):
    .venv/Scripts/python.exe backfill_stats.py
"""
import os
import json
import time
import logging
from typing import Optional

import httpx
from dotenv import load_dotenv

load_dotenv()

from train_model import COMPETITIONS, fetch_fixtures, FINISHED  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(message)s")
log = logging.getLogger("backfill")

API_KEY = os.getenv("API_FOOTBALL_KEY", "")
API_BASE = os.getenv("API_FOOTBALL_BASE", "https://v3.football.api-sports.io")
HEADERS = {"x-rapidapi-key": API_KEY, "x-rapidapi-host": "v3.football.api-sports.io"}

CACHE_PATH = os.path.join(os.path.dirname(__file__), "data", "fixture_stats_cache.json")
THROTTLE_SECONDS = 0.35
MAX_RETRIES = 4

# Mismo mapeo de "type" que usa teamStats.service.ts y scheduler.service.ts (backend),
# para que el dataset de entrenamiento sea consistente con lo que se envía en predicción.
STAT_TYPES = {
    "corners": "Corner Kicks",
    "shots": "Total Shots",
    "shotsOnGoal": "Shots on Goal",
    "possession": "Ball Possession",
}


def _num(v) -> float | None:
    if v is None:
        return None
    try:
        return float(str(v).replace("%", ""))
    except ValueError:
        return None


def _load_cache() -> dict:
    if os.path.exists(CACHE_PATH):
        with open(CACHE_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    return {}


def _save_cache(cache: dict):
    os.makedirs(os.path.dirname(CACHE_PATH), exist_ok=True)
    with open(CACHE_PATH, "w", encoding="utf-8") as f:
        json.dump(cache, f)


def fetch_fixture_statistics(fixture_id: int) -> Optional[list]:
    delay = 1.0
    for attempt in range(MAX_RETRIES):
        try:
            r = httpx.get(
                f"{API_BASE}/fixtures/statistics",
                params={"fixture": fixture_id},
                headers=HEADERS,
                timeout=30,
            )
            if r.status_code == 429 or r.status_code >= 500:
                log.warning("  fixture %s: HTTP %s, reintentando en %.1fs", fixture_id, r.status_code, delay)
                time.sleep(delay)
                delay *= 2
                continue
            data = r.json()
            return data.get("response", [])
        except Exception as e:  # noqa: BLE001
            log.warning("  fixture %s: error %s, reintentando en %.1fs", fixture_id, e, delay)
            time.sleep(delay)
            delay *= 2
    return None


def _extract_team_stats(raw: list, team_id: int) -> dict | None:
    entry = next((s for s in raw if s.get("team", {}).get("id") == team_id), None)
    if not entry or not entry.get("statistics"):
        return None
    items = entry["statistics"]

    def get(type_name: str) -> float | None:
        item = next((x for x in items if x.get("type") == type_name), None)
        return _num(item.get("value")) if item else None

    return {key: get(api_type) for key, api_type in STAT_TYPES.items()}


def run_backfill():
    if not API_KEY:
        log.error("Falta API_FOOTBALL_KEY en el entorno (.env).")
        return

    cache = _load_cache()
    log.info("Caché existente: %d partidos ya guardados", len(cache))

    all_fixtures = []
    for name, league, season in COMPETITIONS:
        fx = fetch_fixtures(league, season)
        log.info("Descargado: %s %s → %d partidos", name, season, len(fx))
        all_fixtures.extend(fx)
        time.sleep(0.5)

    finished = [
        f for f in all_fixtures
        if f.get("fixture", {}).get("status", {}).get("short") in FINISHED
    ]
    pending = [f for f in finished if str(f["fixture"]["id"]) not in cache]
    log.info("Partidos finalizados: %d | ya cacheados: %d | pendientes: %d",
              len(finished), len(finished) - len(pending), len(pending))

    for i, f in enumerate(pending):
        fid = f["fixture"]["id"]
        home_id = f["teams"]["home"]["id"]
        away_id = f["teams"]["away"]["id"]

        raw = fetch_fixture_statistics(fid)
        if raw:
            cache[str(fid)] = {
                "home": _extract_team_stats(raw, home_id),
                "away": _extract_team_stats(raw, away_id),
            }
        else:
            cache[str(fid)] = {"home": None, "away": None}  # sin datos disponibles

        if (i + 1) % 50 == 0:
            _save_cache(cache)
            log.info("Progreso: %d/%d — guardado parcial", i + 1, len(pending))

        time.sleep(THROTTLE_SECONDS)

    _save_cache(cache)
    log.info("Backfill completo. Total en caché: %d partidos → %s", len(cache), CACHE_PATH)


if __name__ == "__main__":
    run_backfill()
