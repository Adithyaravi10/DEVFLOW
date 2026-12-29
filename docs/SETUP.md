# DevFlow setup checklist

## 1. Local PostgreSQL (bundled, no admin rights)

The `scripts/local-db.sh` script controls a portable PostgreSQL 19 stored in `.devdb/`.

```bash
bash scripts/local-db.sh start    # start on 127.0.0.1:5432
bash scripts/local-db.sh status
bash scripts/local-db.sh stop
```

Connection string (already in `backend/.env`):

```
postgres://devflow:devflow@127.0.0.1:5432/devflow
```

If you prefer Docker, run `docker compose up -d` (maps the database to port 5434) and change `DATABASE_URL` to `postgres://devflow:devflow@127.0.0.1:5434/devflow`.

## 2. Backend

```bash
cd backend
npm install
npm run db:migrate
npm run dev
```

Tables created: `repositories`, `pipeline_runs`, `pipeline_stages`, `build_artifacts`, `docker_images`, `deployments`, `container_records`, `health_checks`, `notifications`, plus `app_settings` for encrypted tokens.

## 3. Frontend

```bash
cd frontend
npm install
npm run dev
```

Open http://127.0.0.1:5173.

## 4. GitHub token

1. Open https://github.com/settings/tokens/new?scopes=repo,workflow&description=DevFlow
2. Create the token and copy it.
3. In DevFlow: **Settings → GitHub → Personal access token → Save and verify token**.

Alternatively put `GITHUB_TOKEN=...` in `backend/.env` and restart the backend.

## 5. Add the pipeline to your repository

1. Copy `docs/workflow-template.yml` to `.github/workflows/devflow-pipeline.yml` in your repository.
2. Commit and push it to the default branch (workflow dispatch requires the workflow on the default branch).
3. Optional: add `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` to the repository's Actions secrets to push images to Docker Hub.
4. In DevFlow: **Repositories → Connect Repository**, paste the URL, then **Re-analyze** if you added the workflow after connecting.

## 6. Docker Engine

DevFlow uses the `docker` CLI. Install Docker Desktop for Windows, start it, and check **Settings → Docker Engine** in DevFlow.

Docker Hub pushes from the DevFlow backend also need credentials on **Settings → Docker Hub**.

## 7. Deploy and monitor

1. Run a pipeline and wait for it to succeed.
2. **Images** → pull the pushed image locally with `docker pull <image>` (or use **Build locally**).
3. **Deployments → New deployment** → choose the repository and image → **Deploy with Docker Compose**.
4. **Monitoring** shows HTTP status, response time and container CPU/memory. Checks run every 30 seconds and can be triggered with **Check now**.
