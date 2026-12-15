from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    database_url: str = "postgresql://postgres:password@localhost:5432/football_ai_db"
    redis_url: str = ""
    backend_url: str = "http://localhost:4000"
    model_path: str = "models_saved/xgb_model.joblib"
    min_matches_for_training: int = 20
    # Peso del modelo XGBoost en el blend con la heurística Poisson/Elo (0=solo heurística, 1=solo modelo).
    # Arranca en 0.0 para no cambiar el comportamiento en producción hasta validar el modelo.
    model_blend_weight: float = 0.0

    class Config:
        env_file = ".env"
        extra = "ignore"


settings = Settings()
