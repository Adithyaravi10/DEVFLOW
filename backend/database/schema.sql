-- DevFlow PostgreSQL schema
-- Every table is created idempotently so migrate.js can run many times.

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS repositories (
  id SERIAL PRIMARY KEY,
  github_id BIGINT UNIQUE,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  full_name TEXT NOT NULL UNIQUE,
  html_url TEXT NOT NULL,
  description TEXT,
  language TEXT,
  visibility TEXT,
  default_branch TEXT,
  selected_branch TEXT,
  latest_commit_sha TEXT,
  latest_commit_message TEXT,
  latest_commit_author TEXT,
  latest_commit_at TIMESTAMPTZ,
  branches JSONB NOT NULL DEFAULT '[]'::jsonb,
  analysis JSONB NOT NULL DEFAULT '{}'::jsonb,
  workflow_file TEXT,
  workflow_name TEXT,
  ci_ready BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pipeline_runs (
  id SERIAL PRIMARY KEY,
  repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  github_run_id BIGINT UNIQUE,
  run_number INTEGER,
  branch TEXT,
  commit_sha TEXT,
  commit_message TEXT,
  event TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  conclusion TEXT,
  html_url TEXT,
  actor TEXT,
  dispatched_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  duration_ms INTEGER,
  failure_reason TEXT,
  logs_fetched BOOLEAN NOT NULL DEFAULT false,
  run_attempt INTEGER NOT NULL DEFAULT 1,
  github_updated_at TIMESTAMPTZ,
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Additive migrations for databases created before reruns and sync tracking were stored.
ALTER TABLE pipeline_runs ADD COLUMN IF NOT EXISTS run_attempt INTEGER NOT NULL DEFAULT 1;
ALTER TABLE pipeline_runs ADD COLUMN IF NOT EXISTS github_updated_at TIMESTAMPTZ;
ALTER TABLE pipeline_runs ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS pipeline_stages (
  id SERIAL PRIMARY KEY,
  pipeline_run_id INTEGER NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
  github_job_id BIGINT,
  stage_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued',
  conclusion TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  duration_ms INTEGER,
  steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  log_excerpt TEXT,
  html_url TEXT,
  UNIQUE (pipeline_run_id, stage_key)
);

CREATE TABLE IF NOT EXISTS build_artifacts (
  id SERIAL PRIMARY KEY,
  repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  pipeline_run_id INTEGER REFERENCES pipeline_runs(id) ON DELETE SET NULL,
  github_artifact_id BIGINT UNIQUE,
  name TEXT NOT NULL,
  size_bytes BIGINT,
  expired BOOLEAN NOT NULL DEFAULT false,
  archive_download_url TEXT,
  created_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS docker_images (
  id SERIAL PRIMARY KEY,
  repository_id INTEGER REFERENCES repositories(id) ON DELETE CASCADE,
  pipeline_run_id INTEGER REFERENCES pipeline_runs(id) ON DELETE SET NULL,
  image_name TEXT NOT NULL,
  tag TEXT NOT NULL DEFAULT 'latest',
  full_name TEXT NOT NULL,
  image_id TEXT,
  size_bytes BIGINT,
  digest TEXT,
  registry TEXT,
  source TEXT NOT NULL DEFAULT 'local-build',
  build_status TEXT NOT NULL DEFAULT 'pending',
  push_status TEXT NOT NULL DEFAULT 'not_pushed',
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  publish_run_id BIGINT,
  publish_status TEXT NOT NULL DEFAULT 'not_published',
  publish_url TEXT,
  publish_error TEXT,
  publish_synced_at TIMESTAMPTZ,
  logs TEXT,
  pushed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Additive migration for databases created before Docker Hub tags were stored.
ALTER TABLE docker_images ADD COLUMN IF NOT EXISTS tags JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Additive migration for GitHub Actions hosted image publishing.
ALTER TABLE docker_images ADD COLUMN IF NOT EXISTS publish_run_id BIGINT;
ALTER TABLE docker_images ADD COLUMN IF NOT EXISTS publish_status TEXT NOT NULL DEFAULT 'not_published';
ALTER TABLE docker_images ADD COLUMN IF NOT EXISTS publish_url TEXT;
ALTER TABLE docker_images ADD COLUMN IF NOT EXISTS publish_error TEXT;
ALTER TABLE docker_images ADD COLUMN IF NOT EXISTS publish_synced_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS deployments (
  id SERIAL PRIMARY KEY,
  repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  image_id INTEGER REFERENCES docker_images(id) ON DELETE SET NULL,
  previous_deployment_id INTEGER REFERENCES deployments(id) ON DELETE SET NULL,
  rollback_of INTEGER REFERENCES deployments(id) ON DELETE SET NULL,
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending',
  image_ref TEXT,
  branch TEXT,
  commit_sha TEXT,
  project_name TEXT,
  host_port INTEGER,
  app_port INTEGER,
  url TEXT,
  health_path TEXT DEFAULT '/',
  logs TEXT,
  error_message TEXT,
  kind TEXT NOT NULL DEFAULT 'image',
  compose_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  env_encrypted TEXT,
  pipeline_run_id INTEGER REFERENCES pipeline_runs(id) ON DELETE SET NULL,
  render_service_id TEXT,
  render_deploy_id TEXT,
  render_status TEXT,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Additive migrations for databases created before multi-container project deployments.
ALTER TABLE deployments ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'image';
ALTER TABLE deployments ADD COLUMN IF NOT EXISTS compose_config JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE deployments ADD COLUMN IF NOT EXISTS env_encrypted TEXT;

-- Encrypted runtime environment variables for project deployments (names are stored in clear, values encrypted).
CREATE TABLE IF NOT EXISTS project_env_vars (
  id SERIAL PRIMARY KEY,
  repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  value_encrypted TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (repository_id, name)
);

CREATE TABLE IF NOT EXISTS container_records (
  id SERIAL PRIMARY KEY,
  deployment_id INTEGER REFERENCES deployments(id) ON DELETE CASCADE,
  repository_id INTEGER REFERENCES repositories(id) ON DELETE CASCADE,
  container_id TEXT,
  container_name TEXT,
  image TEXT,
  role TEXT,
  status TEXT,
  health TEXT,
  ports JSONB NOT NULL DEFAULT '[]'::jsonb,
  managed BOOLEAN NOT NULL DEFAULT true,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (container_id)
);

CREATE TABLE IF NOT EXISTS health_checks (
  id SERIAL PRIMARY KEY,
  deployment_id INTEGER REFERENCES deployments(id) ON DELETE CASCADE,
  repository_id INTEGER REFERENCES repositories(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  http_status INTEGER,
  response_time_ms INTEGER,
  error TEXT,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  repository_id INTEGER REFERENCES repositories(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'info',
  title TEXT NOT NULL,
  message TEXT,
  read BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Hosted Docker Compose Simulation Mode runs. These rows never represent real containers.
CREATE TABLE IF NOT EXISTS compose_simulations (
  id SERIAL PRIMARY KEY,
  repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  mode TEXT NOT NULL DEFAULT 'simulation',
  branch TEXT,
  commit_sha TEXT,
  compose_file TEXT,
  status TEXT NOT NULL DEFAULT 'ready',
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  stages JSONB NOT NULL DEFAULT '[]'::jsonb,
  services JSONB NOT NULL DEFAULT '[]'::jsonb,
  validation JSONB NOT NULL DEFAULT '{}'::jsonb,
  env_requirements JSONB NOT NULL DEFAULT '[]'::jsonb,
  logs TEXT,
  error_message TEXT,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS compose_simulation_logs (
  id SERIAL PRIMARY KEY,
  simulation_id INTEGER NOT NULL REFERENCES compose_simulations(id) ON DELETE CASCADE,
  stage_key TEXT,
  level TEXT NOT NULL DEFAULT 'info',
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pipeline_runs_repo ON pipeline_runs(repository_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pipeline_stages_run ON pipeline_stages(pipeline_run_id, position);
CREATE INDEX IF NOT EXISTS idx_deployments_repo ON deployments(repository_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_deployments_pipeline_run ON deployments(pipeline_run_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_deployments_render_pipeline ON deployments (repository_id, pipeline_run_id) WHERE kind = 'render' AND pipeline_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_health_checks_deployment ON health_checks(deployment_id, checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_compose_simulations_repo ON compose_simulations(repository_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_compose_simulation_logs_sim ON compose_simulation_logs(simulation_id, id);
