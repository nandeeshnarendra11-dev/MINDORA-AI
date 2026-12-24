# Cloud GPU Deployment Guide for WEISS AI

WEISS OS is designed so your frontend and Node.js server switch cleanly between your local ASUS ROG Strix G16 (`http://127.0.0.1:8010`) and any remote cloud GPU server using **environment variables only** — zero code edits required.

---

## 1. Package Checkpoints & Container

Copy your trained checkpoints (`weiss_ai/checkpoints/weiss-llm-qlora` and optionally `weiss_ai/checkpoints/weiss-ocr-trocr`) along with the `weiss_ai/` folder to your GPU host (GCP Compute Engine with L4/T4, RunPod, Lambda Labs, AWS EC2 G5, etc.).

### Build & Run with Docker (`weiss_ai/Dockerfile`)

```bash
docker build -f weiss_ai/Dockerfile -t weiss-ai-server:latest .

docker run --gpus all -d \
  --name weiss-ai \
  -p 8010:8010 \
  -e WEISS_HOST=0.0.0.0 \
  -e WEISS_PORT=8010 \
  -e WEISS_LLM_BACKEND=transformers \
  -e WEISS_LLM_BASE_MODEL=Qwen/Qwen2.5-3B-Instruct \
  -e WEISS_LLM_ADAPTER_DIR=/app/weiss_ai/checkpoints/weiss-llm-qlora \
  -e WEISS_REQUIRE_TRAINED_LLM=true \
  -e WEISS_AI_API_KEY="generate-a-long-random-secret" \
  -v $(pwd)/weiss_ai/checkpoints:/app/weiss_ai/checkpoints \
  -v $(pwd)/weiss_ai/data:/app/weiss_ai/data \
  weiss-ai-server:latest
```

---

## 2. TLS Termination & API Protection

Always place a TLS reverse proxy (Nginx, Caddy, or Cloud Load Balancer) in front of port `8010` so Bearer tokens and PDF contents are encrypted in transit:

```nginx
server {
    listen 443 ssl;
    server_name weiss-ai.yourdomain.com;

    client_max_body_size 25M;

    location / {
        proxy_pass http://127.0.0.1:8010;
        proxy_read_timeout 180s;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

---

## 3. Switch WEISS OS to Cloud Mode (Zero Code Changes)

In your WEISS OS Node.js `.env` (or hosting secrets manager):

```env
WEISS_AI_URL="https://weiss-ai.yourdomain.com"
WEISS_AI_API_KEY="exact-same-long-random-secret"
```

Restart the Node server (`npm run start` after `npm run build`).  
`server/weiss-ai-proxy.ts` automatically detects the non-loopback hostname (`endpointMode: "cloud"`), forwards `Authorization: Bearer <WEISS_AI_API_KEY>` server-to-server, and keeps the key completely hidden from browsers.
