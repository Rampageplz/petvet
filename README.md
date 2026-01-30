# Vet Prontuário MVP

MVP completo com frontend PWA (React + Vite) para gravação de áudio e backend FastAPI com processamento assíncrono em fila simples. O áudio é salvo em `backend/storage/audio` e os resultados em `backend/storage/results`.

## Estrutura

```
backend/
  app/
  storage/
frontend/
```

## Pré-requisitos (Windows)

- Node.js 18+
- Python 3.10+
- Git (opcional)

## Configuração do backend

```bash
cd backend
python -m venv .venv
.\.venv\Scripts\activate
pip install -r requirements.txt
copy .env.example .env
```

Edite `.env` se necessário:

- `API_KEY`: chave usada no header `X-API-Key`.
- `FRONTEND_ORIGIN`: origem liberada no CORS (ex: `http://localhost:5173`).
- `MAX_UPLOAD_MB`: limite de upload.
- `USE_WHISPER`: `true` para tentar usar faster-whisper.
- `OPENAI_API_KEY`: habilita geração real de textos via OpenAI.

Rodar o backend:

```bash
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

## Configuração do frontend

```bash
cd frontend
npm install
copy .env.example .env
```

Edite `.env` com a URL do backend:

```
VITE_API_URL=http://localhost:8000
VITE_API_KEY=dev-api-key
```

Rodar o frontend:

```bash
npm run dev
```

Acesse: `http://localhost:5173`

## Teste no celular na mesma rede local

1. Descubra o IP do computador (ex: `192.168.0.10`).
2. No `.env` do frontend, use `VITE_API_URL=http://192.168.0.10:8000`.
3. No `.env` do backend, configure `FRONTEND_ORIGIN=http://192.168.0.10:5173`.
4. Suba backend (`0.0.0.0`) e frontend (`npm run dev`).
5. No celular, acesse `http://192.168.0.10:5173`.

## Cloudflare Tunnel (opcional)

1. Instale o `cloudflared`.
2. Execute:

```bash
cloudflared tunnel --url http://localhost:8000
```

3. Use a URL gerada para acesso externo. Atualize `VITE_API_URL` com essa URL e ajuste `FRONTEND_ORIGIN`.

## Endpoints

- `POST /v1/jobs` (multipart/form-data: `audio`, `meta`)
- `GET /v1/jobs/{job_id}`
- `GET /v1/jobs/{job_id}/result`

Todas as chamadas exigem header `X-API-Key`.
