import asyncio
import json
import os
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Optional
from uuid import uuid4

import httpx
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ValidationError

BASE_DIR = Path(__file__).resolve().parent.parent
AUDIO_DIR = BASE_DIR / "storage" / "audio"
RESULTS_DIR = BASE_DIR / "storage" / "results"

AUDIO_DIR.mkdir(parents=True, exist_ok=True)
RESULTS_DIR.mkdir(parents=True, exist_ok=True)

API_KEY = os.getenv("API_KEY", "dev-api-key")
FRONTEND_ORIGIN = os.getenv("FRONTEND_ORIGIN", "http://localhost:5173")
MAX_UPLOAD_MB = int(os.getenv("MAX_UPLOAD_MB", "50"))
USE_WHISPER = os.getenv("USE_WHISPER", "false").lower() == "true"
OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "")
WORKER_CONCURRENCY = int(os.getenv("WORKER_CONCURRENCY", "1"))
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "base")


def api_key_dependency(x_api_key: Optional[str] = Header(default=None, alias="X-API-Key")):
    if not x_api_key or x_api_key != API_KEY:
        raise HTTPException(status_code=401, detail="API key inválida")
    return x_api_key


app = FastAPI(title="Vet Prontuário MVP API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[FRONTEND_ORIGIN],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class MetaPayload(BaseModel):
    petName: str
    species: str
    weight: Optional[str] = None
    tutorConsent: bool


class JobRecord(BaseModel):
    job_id: str
    status: str
    created_at: str
    updated_at: str
    audio_path: str
    result_path: str
    meta: Dict[str, Any]
    error: Optional[str] = None


jobs: Dict[str, JobRecord] = {}
queue_order: list[str] = []
job_queue: asyncio.Queue[str] = asyncio.Queue()
worker_tasks: list[asyncio.Task] = []


async def enqueue_job(job_id: str) -> None:
    queue_order.append(job_id)
    await job_queue.put(job_id)


async def worker_loop(worker_id: int) -> None:
    while True:
        job_id = await job_queue.get()
        record = jobs.get(job_id)
        if not record:
            job_queue.task_done()
            continue

        if job_id in queue_order:
            queue_order.remove(job_id)

        record.status = "processing"
        record.updated_at = datetime.utcnow().isoformat()
        jobs[job_id] = record
        print(f"[worker-{worker_id}] processando job {job_id}")

        try:
            await asyncio.to_thread(process_job, record)
            record.status = "done"
            record.updated_at = datetime.utcnow().isoformat()
            jobs[job_id] = record
        except Exception as exc:  # noqa: BLE001
            record.status = "error"
            record.error = str(exc)
            record.updated_at = datetime.utcnow().isoformat()
            jobs[job_id] = record
            print(f"[worker-{worker_id}] erro no job {job_id}: {exc}")
        finally:
            job_queue.task_done()


def process_job(record: JobRecord) -> None:
    audio_path = Path(record.audio_path)
    transcript = transcribe_audio(audio_path)
    prontuario, whatsapp_summary = generate_documents(transcript, record.meta)

    result = {
        "transcript": transcript,
        "prontuario": prontuario,
        "whatsapp_summary": whatsapp_summary,
        "meta": record.meta,
    }

    result_path = Path(record.result_path)
    result_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")


def transcribe_audio(audio_path: Path) -> str:
    if USE_WHISPER:
        try:
            from faster_whisper import WhisperModel

            device = "cpu"
            try:
                import torch

                if torch.cuda.is_available():
                    device = "cuda"
            except Exception:  # noqa: BLE001
                device = "cpu"

            model = WhisperModel(WHISPER_MODEL, device=device, compute_type="int8")
            segments, _info = model.transcribe(str(audio_path))
            return " ".join(segment.text.strip() for segment in segments).strip()
        except Exception as exc:  # noqa: BLE001
            print(f"Falha ao usar Whisper: {exc}. Usando stub.")

    return "Transcrição de exemplo: consulta veterinária com informações essenciais do tutor."


def generate_documents(transcript: str, meta: Dict[str, Any]) -> tuple[str, str]:
    if OPENAI_API_KEY:
        try:
            return generate_documents_openai(transcript, meta)
        except Exception as exc:  # noqa: BLE001
            print(f"Erro ao chamar OpenAI: {exc}. Usando stub.")

    prontuario = (
        "IDENTIFICAÇÃO DO PACIENTE\n"
        f"- Nome: {meta.get('petName')}\n"
        f"- Espécie: {meta.get('species')}\n"
        f"- Peso: {meta.get('weight', 'não informado')}\n\n"
        "QUEIXA PRINCIPAL\n"
        "- Relato resumido pelo tutor.\n\n"
        "ANAMNESE\n"
        "- Histórico clínico e evolução dos sintomas.\n\n"
        "EXAME FÍSICO\n"
        "- Sinais vitais e achados relevantes.\n\n"
        "AVALIAÇÃO / IMPRESSÃO CLÍNICA\n"
        "- Suspeitas principais.\n\n"
        "PLANO DIAGNÓSTICO\n"
        "- Exames sugeridos.\n\n"
        "CONDUTA / TRATAMENTO\n"
        "- Medicações e condutas recomendadas.\n\n"
        "ORIENTAÇÕES AO TUTOR\n"
        "- Cuidados domiciliares.\n\n"
        "PLANO DE RETORNO\n"
        "- Reavaliação em X dias.\n"
    )

    whatsapp_summary = (
        f"Resumo da consulta do pet {meta.get('petName')}: "
        "o tutor relatou sintomas leves, foi feito exame e orientações básicas foram passadas. "
        "Aguardar exames complementares."
    )

    return prontuario, whatsapp_summary


def generate_documents_openai(transcript: str, meta: Dict[str, Any]) -> tuple[str, str]:
    prontuario_prompt = (
        "Você é um assistente veterinário. Gere um prontuário estruturado em português "
        "com os seguintes títulos obrigatórios:\n"
        "IDENTIFICAÇÃO DO PACIENTE\n"
        "QUEIXA PRINCIPAL\n"
        "ANAMNESE\n"
        "EXAME FÍSICO\n"
        "AVALIAÇÃO / IMPRESSÃO CLÍNICA\n"
        "PLANO DIAGNÓSTICO\n"
        "CONDUTA / TRATAMENTO\n"
        "ORIENTAÇÕES AO TUTOR\n"
        "PLANO DE RETORNO\n\n"
        "Contexto da consulta:\n"
        f"Paciente: {meta.get('petName')} ({meta.get('species')})\n"
        f"Peso: {meta.get('weight', 'não informado')}\n"
        f"Transcrição: {transcript}\n"
    )

    whatsapp_prompt = (
        "Gere um resumo curto, em português e linguagem simples, para enviar por WhatsApp ao tutor, "
        "com as orientações principais da consulta veterinária.\n\n"
        f"Transcrição: {transcript}\n"
    )

    prontuario_text = call_openai(prontuario_prompt)
    whatsapp_text = call_openai(whatsapp_prompt)

    return prontuario_text.strip(), whatsapp_text.strip()


def call_openai(prompt: str) -> str:
    headers = {
        "Authorization": f"Bearer {OPENAI_API_KEY}",
        "Content-Type": "application/json",
    }
    payload = {
        "model": "gpt-4o-mini",
        "messages": [
            {"role": "system", "content": "Você é um especialista em clínica veterinária."},
            {"role": "user", "content": prompt},
        ],
        "temperature": 0.2,
    }

    with httpx.Client(timeout=60) as client:
        response = client.post("https://api.openai.com/v1/chat/completions", headers=headers, json=payload)
        response.raise_for_status()
        data = response.json()

    return data["choices"][0]["message"]["content"]


@app.on_event("startup")
async def startup_event() -> None:
    print("Iniciando workers...")
    for index in range(max(1, WORKER_CONCURRENCY)):
        task = asyncio.create_task(worker_loop(index + 1))
        worker_tasks.append(task)


@app.on_event("shutdown")
async def shutdown_event() -> None:
    for task in worker_tasks:
        task.cancel()


@app.post("/v1/jobs")
async def create_job(
    audio: UploadFile = File(...),
    meta: str = Form(...),
    _api_key: str = Depends(api_key_dependency),
) -> Dict[str, str]:
    try:
        meta_payload = MetaPayload.model_validate_json(meta)
    except ValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if not meta_payload.tutorConsent:
        raise HTTPException(status_code=400, detail="Consentimento obrigatório")

    job_id = str(uuid4())
    created_at = datetime.utcnow().isoformat()

    filename = audio.filename or "audio.webm"
    suffix = Path(filename).suffix if Path(filename).suffix else ".webm"
    suffix = suffix if suffix.startswith(".") else f".{suffix}"

    audio_path = AUDIO_DIR / f"{job_id}{suffix}"

    max_bytes = MAX_UPLOAD_MB * 1024 * 1024
    size = 0

    with audio_path.open("wb") as buffer:
        while True:
            chunk = await audio.read(1024 * 1024)
            if not chunk:
                break
            size += len(chunk)
            if size > max_bytes:
                audio_path.unlink(missing_ok=True)
                raise HTTPException(status_code=413, detail="Arquivo excede o limite permitido")
            buffer.write(chunk)

    record = JobRecord(
        job_id=job_id,
        status="queued",
        created_at=created_at,
        updated_at=created_at,
        audio_path=str(audio_path),
        result_path=str(RESULTS_DIR / f"{job_id}.json"),
        meta=meta_payload.model_dump(),
    )

    jobs[job_id] = record
    await enqueue_job(job_id)

    print(f"Job {job_id} criado")
    return {"job_id": job_id, "status": record.status}


@app.get("/v1/jobs/{job_id}")
async def get_job(job_id: str, _api_key: str = Depends(api_key_dependency)) -> Dict[str, Any]:
    record = jobs.get(job_id)
    if not record:
        raise HTTPException(status_code=404, detail="Job não encontrado")

    response = {
        "job_id": record.job_id,
        "status": record.status,
        "created_at": record.created_at,
        "updated_at": record.updated_at,
    }

    if record.status == "queued" and job_id in queue_order:
        response["queue_position"] = queue_order.index(job_id) + 1

    if record.error:
        response["error"] = record.error

    return response


@app.get("/v1/jobs/{job_id}/result")
async def get_job_result(job_id: str, _api_key: str = Depends(api_key_dependency)) -> Dict[str, Any]:
    record = jobs.get(job_id)
    if not record:
        raise HTTPException(status_code=404, detail="Job não encontrado")

    if record.status != "done":
        raise HTTPException(status_code=409, detail=f"Job ainda está em {record.status}")

    result_path = Path(record.result_path)
    if not result_path.exists():
        raise HTTPException(status_code=404, detail="Resultado não encontrado")

    return json.loads(result_path.read_text(encoding="utf-8"))
