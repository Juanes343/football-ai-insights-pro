from fastapi import APIRouter, HTTPException, BackgroundTasks
from app.models.schemas import PredictionRequest, PredictionResponse
from app.models.predictor import predictor, MODEL_VERSION
import logging

logger = logging.getLogger(__name__)
router = APIRouter()


@router.post("/predict", response_model=PredictionResponse)
async def predict(request: PredictionRequest):
    try:
        result = predictor.predict(request)
        return result
    except Exception as e:
        logger.error("Prediction error: %s", e)
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/train")
async def train(background_tasks: BackgroundTasks, data: list[dict] = []):
    background_tasks.add_task(_do_train, data)
    return {"message": "Training started in background"}


def _do_train(data: list[dict]):
    training = data
    if not training:
        # Llamada sin dataset (ej. reentrenamiento automático semanal, ver scheduler.service.ts):
        # construir el dataset internamente en vez de depender de que alguien lo envíe por HTTP.
        try:
            import train_model
            logger.info("POST /api/train sin datos: construyendo dataset internamente...")
            training = train_model.build_training_dataset()
        except Exception as e:
            logger.error("No se pudo construir el dataset de entrenamiento: %s", e)
            return
    result = predictor.retrain(training)
    logger.info("Training result: %s", result)


@router.get("/health")
async def health():
    return {
        "status": "ok",
        "model_loaded": predictor.model is not None,
        "model_version": MODEL_VERSION,
    }
