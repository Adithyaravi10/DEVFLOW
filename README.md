# DevFlow

**Build. Test. Deploy. Monitor.**

DevFlow is a personal DevOps platform for your own GitHub repositories. Paste a repository URL, inspect the project, run its CI/CD pipeline through GitHub Actions, build and push a Docker image, deploy it with Docker Compose and watch application health — all from one dashboard.

It is a personal tool: it runs on your machine, has no public sign-up and stores your tokens encrypted.

---

## Features

| Area | What DevFlow does |
| --- | --- |
| Dashboard | Real counts from the database and Docker: repositories, successful and failed pipelines, active deployments, running containers, application health, 7-day pipeline chart, recent projects, runs and deployments |
| GitHub integration | Connect a repository by URL (public, or private with a GitHub token), read repository data, branches, latest commit and structure from the GitHub API |
| Repository analysis | Detects Node.js, React, Node.js + React and Dockerfile projects. Finds `package.json`, dependencies, build/test scripts, Dockerfile, Compose file and GitHub Actions workflows |
| CI/CD pipeline | Dispatches your repository's DevFlow workflow with `workflow_dispatch` on the selected branch. Shows the six stages, steps, durations, logs, artifacts and the failure reason. Also records `push` and `pull_request` runs when you import history |
| Docker images | Images built by the pipeline (read from the run artifact) and local builds with the Docker CLI. Tag, push to Docker Hub, remove, view logs |
| Containers | Lists only containers labelled `devflow.managed=true`. Start, stop, restart and read logs |
| Deployments | Generates a Compose file with an application container, PostgreSQL, a private network and a persistent volume. Deploy, stop, view logs and roll back to a previous image when it still exists locally |
| Monitoring | Real HTTP health checks (status code and response time) plus `docker stats` CPU and memory for managed containers. Healthy / unhealthy / unavailable states |
| Logs & history | One timeline of pipeline, build, test, Docker and deployment logs. Filter by repository, source, status and date |
| Real time | Socket.io events refresh the UI when pipelines, deployments, containers or health change |

## Tech stack

- **Frontend:** React 19, Vite, Tailwind CSS 4, React Router, Axios, Lucide icons, Recharts, socket.io-client
- **Backend:** Node.js, Express 5, PostgreSQL (`pg`), Zod, Axios, `@octokit/rest`, Socket.io
- **DevOps:** Git, GitHub, GitHub Actions, Docker, Docker Compose, Docker Hub
- **Tests:** Jest, Supertest (backend); the test setup is ready for React Testing Library on the frontend

## Project structure

```
DevFlow/
├── frontend/               React + Vite dashboard
│   └── src/
│       ├── components/     UI kit, sidebar, topbar, workflow guide
│       ├── pages/          Dashboard, Repositories, Pipelines, Images, Containers, Deployments, Monitoring, Logs, Settings
│       ├── layouts/        App shell
│       ├── services/       Axios API client, Socket.io client
│       ├── hooks/          useApi, useSocketEvent, useLiveReload
│       └── lib/            Formatting and status helpers
├── backend/
│   ├── controllers/        Thin HTTP handlers
│   ├── routes/             Express routes + Zod schemas
│   ├── services/           GitHub, analysis, pipeline, Docker, deployment, monitoring, logs, settings, realtime
│   ├── middleware/         Validation and error handling
│   ├── database/           schema.sql, pool, migrate script
│   ├── utils/              AES-256-GCM crypto, errors, ZIP reader
│   ├── tests/              Jest + Supertest tests
│   └── server.js
├── .github/workflows/ci.yml   DevFlow's own CI (backend tests + frontend build)
├── docker/                 Notes about generated Compose deployments
├── docs/workflow-template.yml Workflow to copy into your own repositories
├── scripts/local-db.sh     Start/stop the bundled local PostgreSQL (Windows + Git Bash)
├── docker-compose.yml      Optional PostgreSQL container for DevFlow
├── .gitignore
└── README.md
```

## Quick start (this machine)

A local PostgreSQL 19 (portable, no admin rights needed) lives in `.devdb/` and runs on `127.0.0.1:5432` with user `devflow`, password `devflow`, database `devflow`.

```bash
# 1. Start the database (only if it is not running)
bash scripts/local-db.sh start

# 2. Backend  → http://127.0.0.1:5000
cd backend
npm install
cp .env.example .env        # already created here with a random APP_ENCRYPTION_KEY
npm run db:migrate
npm run dev

# 3. Frontend → http://127.0.0.1:5173  (Vite proxies /api and /socket.io to the backend)
cd frontend
npm install
npm run dev
```

Open **http://127.0.0.1:5173**.

### Environment variables (backend/.env)

| Variable | Purpose |
| --- | --- |
| `PORT` | Backend port (default 5000) |
| `FRONTEND_ORIGIN` | Allowed browser origin (default `http://localhost:5173`) |
| `DATABASE_URL` | PostgreSQL connection string |
| `APP_ENCRYPTION_KEY` | 32-byte hex key that encrypts stored tokens (AES-256-GCM) |
| `GITHUB_TOKEN` | Optional. A token can also be saved from the Settings page |
| `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN` | Optional. Used for `docker push` from DevFlow |
| `PIPELINE_SYNC_INTERVAL_MS` | How often active GitHub runs are synced (default 10000) |
| `REPO_SYNC_INTERVAL_MS` | How often recent runs, new workflow runs and rerun attempts are checked on GitHub (default 30000) |
| `MONITOR_INTERVAL_MS` | Health-check interval (default 30000) |
| `WORKSPACE_DIR` | Where cloned repos and generated Compose files are kept (default `./.workspace`) |

Generate a key with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Connect your first repository

1. **Add the workflow to your repository.** Open `docs/workflow-template.yml`, copy it to `.github/workflows/devflow-pipeline.yml` (or save it as `.github/workflows/devflow.yml` / `devflow.yaml`) in your repository and push it to the default branch. DevFlow recognizes those file names and any workflow that contains the `# devflow-pipeline` marker. The workflow must define the `workflow_dispatch` trigger. The Connect page and every repository page have a **Copy workflow YAML** button.
2. **Add repository secrets** in GitHub → *Settings → Secrets and variables → Actions*:
   - `DOCKERHUB_USERNAME`
   - `DOCKERHUB_TOKEN` (Docker Hub → Account settings → Personal access tokens, Read & Write)
   Without them the image is built but not pushed, and DevFlow records the push as `not_pushed`.
3. **Create a GitHub token** for DevFlow: classic token with `repo` and `workflow` scopes (or a fine-grained token with Contents read, Actions read/write, Workflows read/write). Save it on the **Settings** page. It is checked against the GitHub API, encrypted with AES-256-GCM and never returned to the browser in full.
4. In DevFlow open **Repositories → Connect Repository**, paste the URL, for example `https://github.com/username/student-management-system`.
5. Pick a branch, then click **Run Pipeline**.

DevFlow never commits to or pushes code into your repositories. The generated Dockerfile (used only when your repository has none) is written inside the GitHub Actions runner.

## Pipeline stages and the deployment gate

The workflow runs six GitHub Actions jobs, mapped to DevFlow stages:

1. `checkout` — Repository Checkout
2. `install` — Dependency Installation
3. `build` — Application Build
4. `test` — Automated Testing (fails when there is no test script)
5. `artifact` — Artifact Generation
6. `docker` — Docker Image Creation (builds, and pushes to Docker Hub when secrets exist)

`artifact` and `docker` both `needs: test`, so a failing test stops the pipeline before any image is created. DevFlow only registers a Docker image for a run that finished with `success`.

## Deploying with Docker Compose

Open **Deployments → New deployment**, choose a repository and an image that exists in the local Docker Engine. DevFlow writes `backend/.workspace/deployments/<project>/docker-compose.yml` with:

- `app` — your image on a host port from 4100–4199
- `db` — `postgres:16-alpine` with a `pg_isready` health check
- a private bridge network and a persistent `pgdata` volume
- labels `devflow.managed=true`, `devflow.repository`, `devflow.deployment`, `devflow.role` on every container

**Rollback** starts a new deployment with the image of an earlier deployment, but only when that image still exists locally (`docker image inspect`). Otherwise DevFlow refuses and explains why.

## Security notes

- Tokens are encrypted at rest (AES-256-GCM) and only ever sent masked to the frontend.
- Repository URLs are validated against `github.com`; all request bodies, params and queries are validated with Zod.
- Docker commands are run with `execFile` and argument arrays — no shell and no user-supplied command strings.
- Container actions check the `devflow.managed=true` label before touching a container; DevFlow refuses to control any other container.
- Docker Hub login uses `docker login --password-stdin`; the token never appears on the command line.
- Git checkout in the workspace passes the GitHub token through `GIT_ASKPASS` and an environment variable, not through the URL.

## Tests

```bash
cd backend && npm test        # Jest + Supertest: 27 tests
cd frontend && npm run build  # production build check
```

## What needs Docker and what does not

| Works without Docker | Needs Docker Engine |
| --- | --- |
| Connect repositories, branch selection, analysis | Local image build, push, remove |
| Pipeline dispatch, status, stages, logs, artifacts, image records | Container start/stop/restart/logs |
| Dashboard counts, pipeline history, logs page | Docker Compose deployments, rollback |
| | Container CPU/memory, deployment health checks |

When Docker is missing, DevFlow shows a clear notice on the affected pages and returns HTTP 503 with the reason.

## UI design

The interface adapts the lavender "Parcelly" courier-app design language to a desktop dashboard: soft lavender background, serif display headings (Fraunces), white 28px-radius cards, deep-purple gradient hero cards, pill buttons, dark active navigation pills and icon tiles. On mobile the layout collapses to a top bar with the brand and a floating bottom navigation bar.
