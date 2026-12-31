-- Tarefas recorrentes do sistema (limpeza de hora em hora, leituras diárias...).
-- O horário da próxima execução fica no banco: funciona com um worker sempre
-- ligado ou com uma tarefa agendada que acorda de tempos em tempos (Hostinger
-- sem VPS), e nunca roda duas vezes ao mesmo tempo.
CREATE TABLE scheduled_tasks (
  key              text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9._-]{1,60}$'),
  next_run_at      timestamptz NOT NULL,
  locked_until     timestamptz,
  last_started_at  timestamptz,
  last_finished_at timestamptz,
  last_error       text CHECK (length(last_error) <= 1000),
  last_result      jsonb
);

ALTER TABLE scheduled_tasks ENABLE ROW LEVEL SECURITY;
CREATE POLICY scheduled_tasks_system ON scheduled_tasks FOR ALL
  USING (app_is_system()) WITH CHECK (app_is_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON scheduled_tasks TO prisma_app;
