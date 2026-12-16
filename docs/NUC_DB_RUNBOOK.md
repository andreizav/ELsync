# Intel NUC Deployment & PostgreSQL Isolation Runbook (`T-004`)

> **Zero-Seed:** All credentials live only in `.env` on the NUC host (never committed to Git) and in ELsync's encrypted `AES-256-GCM` `Secret` store (`secret://<id>`).

## 1. PostgreSQL Isolation Topology on Intel NUC

PostgreSQL binds strictly to `127.0.0.1:${POSTGRES_PORT:-5432}` inside `docker/docker-compose.yml` (never `0.0.0.0`). Databases follow strict project isolation:

| Database | Role | Purpose | Isolation |
| :--- | :--- | :--- | :--- |
| `elsync_db` | `elsync_role` | ELsync workflows, runs, chat threads, translations, `WriteLedger`, secrets | `REVOKE ALL FROM PUBLIC`, owned by `elsync_role` only |
| `platform_shared` | `platform_shared_role` | Cross-project registries, global dictionaries, centralized infrastructure metrics | `REVOKE ALL FROM PUBLIC`, no access from `elsync_role` |

### Initialization & Healthcheck

```bash
# 1. Verify SQL plan without touching PostgreSQL
scripts/init-nuc-db.sh --dry-run

# 2. Initialize isolated databases + roles and run Prisma migrations on NUC
ELSYNC_DB_PASSWORD="<from-vault>" \
PLATFORM_SHARED_DB_PASSWORD="<from-vault>" \
  scripts/init-nuc-db.sh --migrate

# 3. Network healthcheck (loopback only)
pg_isready -h 127.0.0.1 -p "${POSTGRES_PORT:-5432}"
```

## 2. Reference Translation Workflow (WA / TG + Primary → Fallback)

```text
whatsapp.baileys.trigger / telegram.teleproto.trigger
   └─▶ text.translate.action (targetLang, allowedChatIds, primaryModel → fallbackModels)
         ├─▶ Persistence (PostgreSQL `elsync_db`, SHA-256 `dedupKey` idempotency)
         └─▶ Destination (WA / TG delivery + `WriteLedger` anti-loop check)
```

### Supported Provider Profiles (Settings → AI Providers & CLI Agents)
- **Local LLM (Tier-1 / Fallback):** Magnitude (`http://127.0.0.1:10100/inference/v1`, `Qwen3.8 Flash Next`; in Docker: `http://host.docker.internal:10100/inference/v1`) and/or Ollama (`http://127.0.0.1:11434`).
- **Claude:** Claude CLI (subscription login or `ANTHROPIC_API_KEY` via `secret://<id>`) and Anthropic API provider.
- **Antigravity Gemini:** Gemini CLI (`GEMINI_CLI`) and Gemini Interactions API provider (`POST /v1beta/interactions`).
