# docker/

DevFlow generates its deployment compose files at runtime into `backend/.workspace/deployments/<project>/docker-compose.yml`.
Each generated file contains:

- `app` — your application image (built by the GitHub Actions pipeline or locally)
- `db` — a `postgres:16-alpine` container with a health check
- `devflow` — a private bridge network
- `pgdata` — a persistent named volume

Every container carries the labels `devflow.managed=true`, `devflow.repository`, `devflow.deployment` and `devflow.role`.
DevFlow only lists and controls containers that have `devflow.managed=true`.

The root `docker-compose.yml` provides a PostgreSQL container for DevFlow itself.

The workflow template that runs in your own repositories lives in `docs/workflow-template.yml`.
