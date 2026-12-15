import os
import json
import math
import time
import logging
from datetime import datetime
from typing import Optional

import numpy as np
import joblib
from xgboost import XGBClassifier
from sklearn.metrics import log_loss, accuracy_score
from app.core.config import settings

logger = logging.getLogger(__name__)

MODEL_VERSION = "4.0.0"

# Ruta del archivo de ratings Elo (generado por train_model.py).
ELO_PATH = os.path.join(os.path.dirname(settings.model_path) or ".", "elo_ratings.json")
METRICS_PATH = os.path.join(os.path.dirname(settings.model_path) or ".", "metrics.json")
DEFAULT_ELO = 1500.0
LABEL_MAP = {"HOME_WIN": 0, "DRAW": 1, "AWAY_WIN": 2}
OUTCOME_NAMES = ["HOME_WIN", "DRAW", "AWAY_WIN"]

FEATURE_NAMES = [
    "home_form", "away_form", "home_scored", "home_conceded", "away_scored", "away_conceded",
    "h2h_adv", "attack_diff", "defence_diff", "home_match_count", "away_match_count",
    "home_elo_n", "away_elo_n", "elo_diff",
    "home_form_venue", "away_form_venue", "home_scored_venue", "away_scored_venue",
    "home_rest_days", "away_rest_days", "rest_diff",
    "corners_diff", "shots_diff", "shots_on_goal_diff", "possession_diff",
]

# Defaults usados cuando faltan estadísticas avanzadas de equipo (deben coincidir
# con teamStats.service.ts DEFAULT_PROFILE para que entrenamiento y predicción sean consistentes).
DEFAULT_TEAM_STATS = {"corners": 5.0, "shots": 12.0, "shotsOnGoal": 4.0, "possession": 50.0}


def _form_score(matches: list[dict], team_id: int) -> float:
    """Convert last 5 results to a form score (0-1)."""
    points = []
    for m in matches[-5:]:
        home = m.get("homeTeamId") == team_id
        hg = m.get("homeScore", 0) or 0
        ag = m.get("awayScore", 0) or 0
        if home:
            points.append(3 if hg > ag else (1 if hg == ag else 0))
        else:
            points.append(3 if ag > hg else (1 if hg == ag else 0))
    return sum(points) / (len(points) * 3) if points else 0.5


def _avg_goals(matches: list[dict], team_id: int, scored: bool = True) -> float:
    values = []
    for m in matches:
        home = m.get("homeTeamId") == team_id
        if scored:
            values.append((m.get("homeScore") or 0) if home else (m.get("awayScore") or 0))
        else:
            values.append((m.get("awayScore") or 0) if home else (m.get("homeScore") or 0))
    return float(np.mean(values)) if values else 1.2


def _h2h_advantage(h2h: list[dict], home_id: int) -> float:
    wins = draws = losses = 0
    for m in h2h[-10:]:
        home = m.get("homeTeamId") == home_id
        hg = m.get("homeScore", 0) or 0
        ag = m.get("awayScore", 0) or 0
        if hg == ag:
            draws += 1
        elif (home and hg > ag) or (not home and ag > hg):
            wins += 1
        else:
            losses += 1
    total = wins + draws + losses or 1
    return wins / total


def _parse_iso(s) -> Optional[datetime]:
    if not s:
        return None
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except Exception:
        return None


def _rest_days(matches: list[dict], kickoff_str, default: float = 7.0) -> float:
    """Días de descanso entre el último partido conocido y el kickoff del partido a predecir."""
    kickoff = _parse_iso(kickoff_str)
    if kickoff is None or not matches:
        return default
    last_date = _parse_iso(matches[-1].get("date"))
    if last_date is None:
        return default
    try:
        if kickoff.tzinfo is None and last_date.tzinfo is not None:
            kickoff = kickoff.replace(tzinfo=last_date.tzinfo)
        elif last_date.tzinfo is None and kickoff.tzinfo is not None:
            last_date = last_date.replace(tzinfo=kickoff.tzinfo)
        days = (kickoff - last_date).total_seconds() / 86400.0
        return float(max(0.0, min(30.0, days)))
    except Exception:
        return default


def _team_stats_diff(home_stats: Optional[dict], away_stats: Optional[dict]):
    h = home_stats or {}
    a = away_stats or {}

    def g(d: dict, key: str) -> float:
        v = d.get(key)
        return float(v) if v is not None else DEFAULT_TEAM_STATS[key]

    return (
        g(h, "corners") - g(a, "corners"),
        g(h, "shots") - g(a, "shots"),
        g(h, "shotsOnGoal") - g(a, "shotsOnGoal"),
        g(h, "possession") - g(a, "possession"),
    )


def build_features(request, home_elo: float = DEFAULT_ELO, away_elo: float = DEFAULT_ELO) -> np.ndarray:
    home_id = request.homeTeamId
    away_id = request.awayTeamId
    home = request.homeLastMatches
    away = request.awayLastMatches
    h2h = request.headToHead

    home_form = _form_score(home, home_id)
    away_form = _form_score(away, away_id)
    home_scored = _avg_goals(home, home_id, scored=True)
    home_conceded = _avg_goals(home, home_id, scored=False)
    away_scored = _avg_goals(away, away_id, scored=True)
    away_conceded = _avg_goals(away, away_id, scored=False)
    h2h_adv = _h2h_advantage(h2h, home_id)

    # Simple attack/defence rating (0-1 scale)
    attack_diff = min(1.0, (home_scored - away_conceded) / 3)
    defence_diff = min(1.0, (away_scored - home_conceded) / 3)

    # Rating Elo (nivel histórico del equipo), normalizado.
    home_elo_n = (home_elo - DEFAULT_ELO) / 400.0
    away_elo_n = (away_elo - DEFAULT_ELO) / 400.0
    elo_diff = (home_elo - away_elo) / 400.0

    # Forma/goles específicos de la sede: solo partidos donde cada equipo jugó ese rol exacto
    # (local jugando de local / visitante jugando de visitante), más predictivo que mezclar todo.
    home_venue_matches = [m for m in home if m.get("homeTeamId") == home_id]
    away_venue_matches = [m for m in away if m.get("awayTeamId") == away_id]
    home_form_venue = _form_score(home_venue_matches, home_id) if home_venue_matches else 0.5
    away_form_venue = _form_score(away_venue_matches, away_id) if away_venue_matches else 0.5
    home_scored_venue = _avg_goals(home_venue_matches, home_id, scored=True) if home_venue_matches else 1.2
    away_scored_venue = _avg_goals(away_venue_matches, away_id, scored=True) if away_venue_matches else 1.2

    # Descanso entre partidos (fatiga relativa)
    kickoff = getattr(request, "kickoff", None)
    home_rest = _rest_days(home, kickoff)
    away_rest = _rest_days(away, kickoff)
    rest_diff = home_rest - away_rest

    # Estadísticas avanzadas de equipo (posesión, tiros, córners), si llegaron en la petición
    home_stats = getattr(request, "homeTeamStats", None)
    away_stats = getattr(request, "awayTeamStats", None)
    corners_diff, shots_diff, shots_on_goal_diff, possession_diff = _team_stats_diff(home_stats, away_stats)

    return np.array([[
        home_form,
        away_form,
        home_scored,
        home_conceded,
        away_scored,
        away_conceded,
        h2h_adv,
        attack_diff,
        defence_diff,
        len(home),
        len(away),
        home_elo_n,
        away_elo_n,
        elo_diff,
        home_form_venue,
        away_form_venue,
        home_scored_venue,
        away_scored_venue,
        home_rest,
        away_rest,
        rest_diff,
        corners_diff,
        shots_diff,
        shots_on_goal_diff,
        possession_diff,
    ]])


def _score(probs: np.ndarray, y_true: np.ndarray) -> dict:
    """Accuracy, log-loss y Brier score (multiclase) de una matriz de probabilidades vs. etiquetas reales."""
    preds = np.argmax(probs, axis=1)
    acc = float(accuracy_score(y_true, preds))
    try:
        ll = float(log_loss(y_true, probs, labels=[0, 1, 2]))
    except Exception:
        ll = None
    onehot = np.eye(3)[y_true]
    brier = float(np.mean(np.sum((probs - onehot) ** 2, axis=1)))
    return {"accuracy": round(acc, 4), "log_loss": round(ll, 4) if ll is not None else None, "brier": round(brier, 4)}


class FootballPredictor:
    def __init__(self):
        self.model: Optional[XGBClassifier] = None
        self.elo: dict = {}
        self._elo_mtime: float = 0.0
        self._load_model()
        self._load_elo()

    def _load_model(self):
        path = settings.model_path
        if os.path.exists(path):
            try:
                self.model = joblib.load(path)
                logger.info("XGBoost model loaded from %s", path)
            except Exception as e:
                logger.warning("Failed to load model: %s", e)

    def _load_elo(self):
        """Carga (o recarga si cambió) los ratings Elo desde disco."""
        try:
            if os.path.exists(ELO_PATH):
                mtime = os.path.getmtime(ELO_PATH)
                if mtime != self._elo_mtime:
                    with open(ELO_PATH, "r", encoding="utf-8") as f:
                        self.elo = json.load(f)
                    self._elo_mtime = mtime
                    logger.info("Elo ratings cargados (%d equipos)", len(self.elo))
        except Exception as e:
            logger.warning("Failed to load Elo ratings: %s", e)

    def _team_elo(self, team_id) -> float:
        self._load_elo()
        return float(self.elo.get(str(team_id), DEFAULT_ELO))

    def _poisson_markets(self, home_xg: float, away_xg: float, max_goals: int = 8):
        """Distribución de marcadores vía dos Poisson independientes. Devuelve
        (home_p, draw_p, away_p, btts, over25, best_home_goals, best_away_goals)."""
        ph = [math.exp(-home_xg) * home_xg ** i / math.factorial(i) for i in range(max_goals + 1)]
        pa = [math.exp(-away_xg) * away_xg ** j / math.factorial(j) for j in range(max_goals + 1)]

        home_win = draw = away_win = btts = over25 = 0.0
        best_i, best_j, best_p = 0, 0, -1.0
        for i in range(max_goals + 1):
            for j in range(max_goals + 1):
                p = ph[i] * pa[j]
                if i > j:
                    home_win += p
                elif i == j:
                    draw += p
                else:
                    away_win += p
                if i > 0 and j > 0:
                    btts += p
                if i + j >= 3:
                    over25 += p
                if p > best_p:
                    best_i, best_j, best_p = i, j, p

        total = (home_win + draw + away_win) or 1.0
        return home_win / total, draw / total, away_win / total, btts, over25, best_i, best_j

    def _solve_goals_for_probs(self, p_final, total_goals: float):
        """Encuentra (home_xg, away_xg) tal que la distribución Poisson resultante reproduzca
        la proporción home/away de p_final, manteniendo el total de goles esperado.
        Evita que btts/over25/marcador queden desalineados del 1X2 final tras el blend."""
        target_ha = p_final[0] + p_final[2]
        if target_ha < 1e-6:
            half = max(0.15, total_goals / 2)
            return half, half
        target_ratio = p_final[0] / target_ha

        lo, hi = -6.0, 6.0
        for _ in range(20):
            mid = (lo + hi) / 2
            hx = max(0.05, total_goals / 2 + mid / 2)
            ax = max(0.05, total_goals / 2 - mid / 2)
            hp, _dp, ap, *_ = self._poisson_markets(hx, ax)
            ratio = hp / (hp + ap) if (hp + ap) > 1e-9 else 0.5
            if ratio < target_ratio:
                lo = mid
            else:
                hi = mid
        sup = (lo + hi) / 2
        return max(0.15, total_goals / 2 + sup / 2), max(0.15, total_goals / 2 - sup / 2)

    def _feature_importance(self) -> dict:
        try:
            importances = self.model.feature_importances_
            return {name: round(float(val), 4) for name, val in zip(FEATURE_NAMES, importances)}
        except Exception:
            return {}

    def predict(self, request) -> dict:
        home_elo = self._team_elo(request.homeTeamId)
        away_elo = self._team_elo(request.awayTeamId)

        features = build_features(request, home_elo, away_elo)
        home_xg, away_xg = self._expected_goals(request, home_elo, away_elo)
        home_p, draw_p, away_p, btts, over25, best_i, best_j = self._poisson_markets(home_xg, away_xg)
        p_poisson = np.array([home_p, draw_p, away_p])

        weight = float(getattr(settings, "model_blend_weight", 0.0) or 0.0)
        enough_history = len(request.homeLastMatches) >= 3 and len(request.awayLastMatches) >= 3
        p_final = p_poisson
        used_model = False

        if self.model is not None and weight > 0 and enough_history:
            try:
                n_features = getattr(self.model, "n_features_in_", features.shape[1])
                if features.shape[1] == n_features:
                    p_model = np.asarray(self.model.predict_proba(features)[0], dtype=float)
                    p_final = weight * p_model + (1 - weight) * p_poisson
                    used_model = True
                else:
                    logger.warning(
                        "Shape de features (%d) no coincide con el modelo entrenado (%d); usando heurística.",
                        features.shape[1], n_features,
                    )
            except Exception as e:
                logger.warning("Error usando el modelo entrenado, cae a heurística: %s", e)

        if used_model:
            # Re-anclar goles esperados y mercados derivados al 1X2 final (ya mezclado con el modelo)
            total_goals = home_xg + away_xg
            home_xg, away_xg = self._solve_goals_for_probs(p_final, total_goals)
            _, _, _, btts, over25, best_i, best_j = self._poisson_markets(home_xg, away_xg)

        outcome = OUTCOME_NAMES[int(np.argmax(p_final))]
        confidence = float(max(p_final))

        result = {
            "fixtureId": request.fixtureId,
            "predictedOutcome": outcome,
            "homeWinProb": round(float(p_final[0]), 4),
            "drawProb": round(float(p_final[1]), 4),
            "awayWinProb": round(float(p_final[2]), 4),
            "confidence": round(confidence, 4),
            "expectedHomeGoals": round(float(home_xg), 2),
            "expectedAwayGoals": round(float(away_xg), 2),
            "mostLikelyScore": f"{best_i}-{best_j}",
            "btts": round(float(btts), 4),
            "over25": round(float(over25), 4),
            "modelVersion": MODEL_VERSION,
            "modelWeight": round(weight, 2) if used_model else 0.0,
            "featureImportance": self._feature_importance() if used_model else {},
        }
        return result

    def _expected_goals(self, request, home_elo: float = DEFAULT_ELO, away_elo: float = DEFAULT_ELO) -> tuple[float, float]:
        home_id = request.homeTeamId
        away_id = request.awayTeamId
        home_attack = _avg_goals(request.homeLastMatches, home_id, scored=True)
        home_defence = _avg_goals(request.homeLastMatches, home_id, scored=False)
        away_attack = _avg_goals(request.awayLastMatches, away_id, scored=True)
        away_defence = _avg_goals(request.awayLastMatches, away_id, scored=False)
        league_avg = 1.3

        # 1) Goles esperados por forma reciente
        home_xg_form = max(0.2, home_attack * (away_defence / league_avg) * 1.1)  # ventaja local
        away_xg_form = max(0.2, away_attack * (home_defence / league_avg))

        # 2) Goles esperados por Elo (supremacía del equipo más fuerte)
        HOME_ADV = 65.0
        ELO_PER_GOAL = 130.0
        total_form = home_xg_form + away_xg_form
        total = total_form if total_form >= 1.6 else 1.6  # piso razonable de goles totales
        sup = (home_elo + HOME_ADV - away_elo) / ELO_PER_GOAL  # supremacía en goles
        home_xg_elo = max(0.15, total / 2 + sup / 2)
        away_xg_elo = max(0.15, total / 2 - sup / 2)

        # 3) Mezcla 50/50 forma + Elo
        home_xg = 0.5 * home_xg_form + 0.5 * home_xg_elo
        away_xg = 0.5 * away_xg_form + 0.5 * away_xg_elo
        return home_xg, away_xg

    def _fit(self, X: np.ndarray, y: np.ndarray) -> XGBClassifier:
        model = XGBClassifier(
            n_estimators=200, max_depth=5, learning_rate=0.05,
            eval_metric="mlogloss", num_class=3, objective="multi:softprob",
        )
        model.fit(X, y)
        return model

    def _deploy(self, model: XGBClassifier):
        os.makedirs(os.path.dirname(settings.model_path) or ".", exist_ok=True)
        joblib.dump(model, settings.model_path)
        self.model = model

    def _save_candidate(self, model: XGBClassifier):
        try:
            model_dir = os.path.dirname(settings.model_path) or "."
            os.makedirs(model_dir, exist_ok=True)
            path = os.path.join(model_dir, f"xgb_model_candidate_{int(time.time())}.joblib")
            joblib.dump(model, path)
            logger.info("Candidato guardado sin desplegar: %s", path)
        except Exception as e:
            logger.warning("No se pudo guardar el candidato: %s", e)

    def _persist_metrics(self, metrics: dict, deployed: bool, reason: str):
        try:
            history = []
            if os.path.exists(METRICS_PATH):
                with open(METRICS_PATH, "r", encoding="utf-8") as f:
                    history = json.load(f)
            history.append({
                "timestamp": datetime.utcnow().isoformat(),
                "deployed": deployed,
                "reason": reason,
                "metrics": metrics,
            })
            with open(METRICS_PATH, "w", encoding="utf-8") as f:
                json.dump(history[-50:], f, indent=2)  # conserva las últimas 50 corridas
        except Exception as e:
            logger.warning("No se pudieron persistir las métricas: %s", e)

    def _passes_gate(self, metrics: dict) -> tuple[bool, str]:
        candidate = metrics["candidate"]
        baseline = metrics["baseline_elo"]

        if candidate["log_loss"] is None:
            return False, "candidato sin log_loss calculable"
        if candidate["log_loss"] > baseline["log_loss"] + 0.02:
            return False, f"candidato no supera el baseline Elo (log_loss {candidate['log_loss']} vs {baseline['log_loss']})"

        previous = metrics.get("previous_model")
        if previous is not None and previous.get("log_loss") is not None:
            if candidate["accuracy"] < previous["accuracy"] - 0.01 or candidate["log_loss"] > previous["log_loss"] + 0.02:
                return False, (
                    f"candidato empeora vs. modelo en producción "
                    f"(acc {candidate['accuracy']} vs {previous['accuracy']}, "
                    f"log_loss {candidate['log_loss']} vs {previous['log_loss']})"
                )

        return True, "ok"

    def retrain(self, training_data: list[dict]) -> dict:
        """Reentrena XGBoost con histórico de partidos, con split cronológico por
        competición, métricas de validación reales y un gate que evita desplegar
        un modelo peor que el heurístico Elo o que el modelo ya en producción."""
        if len(training_data) < settings.min_matches_for_training:
            return {"success": False, "reason": "insufficient data"}

        rows = [r for r in training_data if r.get("outcome") in LABEL_MAP]
        if len(rows) < settings.min_matches_for_training:
            return {"success": False, "reason": "insufficient labelled data"}

        # Split 80/20 POR COMPETICIÓN (evita sesgar el holdout hacia lo último del dataset
        # global, que mezcla ligas de clubes y selecciones con calendarios muy distintos).
        groups: dict[str, list[dict]] = {}
        for r in rows:
            groups.setdefault(r.get("competition") or "unknown", []).append(r)

        train_rows: list[dict] = []
        test_rows: list[dict] = []
        for _, grp in groups.items():
            split = max(1, int(len(grp) * 0.8)) if len(grp) > 1 else len(grp)
            train_rows.extend(grp[:split])
            test_rows.extend(grp[split:])

        X_full = np.array([r["features"] for r in rows])
        y_full = np.array([LABEL_MAP[r["outcome"]] for r in rows])

        # Dataset muy chico para un holdout confiable: entrena con todo, sin gate.
        if len(test_rows) < 10 or len(train_rows) < settings.min_matches_for_training:
            model = self._fit(X_full, y_full)
            self._deploy(model)
            logger.info("Model retrained on %d samples (sin holdout, dataset pequeño)", len(rows))
            return {"success": True, "deployed": True, "samples": len(rows), "reason": "dataset pequeño, sin holdout"}

        X_train = np.array([r["features"] for r in train_rows])
        y_train = np.array([LABEL_MAP[r["outcome"]] for r in train_rows])
        X_test = np.array([r["features"] for r in test_rows])
        y_test = np.array([LABEL_MAP[r["outcome"]] for r in test_rows])

        candidate = self._fit(X_train, y_train)
        p_candidate = candidate.predict_proba(X_test)

        # Baseline 1: distribución marginal del train set (probabilidad constante = frecuencia de clases)
        class_freq = np.array([np.mean(y_train == k) for k in range(3)])
        p_marginal = np.tile(class_freq, (len(y_test), 1))

        # Baseline 2: regresión logística de un solo feature (elo_diff) — cuánto explica el Elo solo
        elo_idx = FEATURE_NAMES.index("elo_diff")
        from sklearn.linear_model import LogisticRegression
        elo_only = LogisticRegression(max_iter=200)
        elo_only.fit(X_train[:, [elo_idx]], y_train)
        p_elo = elo_only.predict_proba(X_test[:, [elo_idx]])
        # LogisticRegression puede omitir clases ausentes en y_train; alinear columnas a [0,1,2]
        p_elo_full = np.zeros((len(y_test), 3))
        for i, cls in enumerate(elo_only.classes_):
            p_elo_full[:, cls] = p_elo[:, i]
        row_sums = p_elo_full.sum(axis=1, keepdims=True)
        row_sums[row_sums == 0] = 1.0
        p_elo_full = p_elo_full / row_sums

        metrics = {
            "n_train": len(y_train),
            "n_test": len(y_test),
            "candidate": _score(p_candidate, y_test),
            "baseline_marginal": _score(p_marginal, y_test),
            "baseline_elo": _score(p_elo_full, y_test),
        }

        if self.model is not None:
            try:
                n_features = getattr(self.model, "n_features_in_", -1)
                if n_features == X_test.shape[1]:
                    metrics["previous_model"] = _score(self.model.predict_proba(X_test), y_test)
            except Exception as e:
                logger.warning("No se pudo evaluar el modelo previo en el holdout: %s", e)

        deploy, reason = self._passes_gate(metrics)
        if deploy:
            final_model = self._fit(X_full, y_full)
            self._deploy(final_model)
        else:
            self._save_candidate(candidate)

        self._persist_metrics(metrics, deployed=deploy, reason=reason)
        logger.info("Retrain: deployed=%s reason=%s metrics=%s", deploy, reason, metrics)
        return {"success": True, "deployed": deploy, "reason": reason, "samples": len(rows), "metrics": metrics}


predictor = FootballPredictor()
