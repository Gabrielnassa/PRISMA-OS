-- Consultor: conversa por cliente e análise da equipe de especialistas.
-- As observações por regra não são guardadas: saem dos dados na hora.

CREATE TABLE consultant_threads (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- Encerrada ao começar outra conversa: a atual é a única aberta do cliente.
  closed_at       timestamptz,
  UNIQUE (id, client_id),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX consultant_threads_open_idx ON consultant_threads (client_id) WHERE closed_at IS NULL;

CREATE TABLE consultant_messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id       uuid NOT NULL,
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  -- `question`: escrita por uma pessoa; `answer`: resposta do Consultor; `team`: análise da equipe.
  kind            text NOT NULL CHECK (kind IN ('question', 'answer', 'team')),
  status          text NOT NULL DEFAULT 'done' CHECK (status IN ('running', 'done', 'failed')),
  text            text NOT NULL DEFAULT '' CHECK (length(text) <= 20000),
  body            jsonb NOT NULL DEFAULT '{}'::jsonb,
  error           text CHECK (length(error) <= 2000),
  content_item_id uuid REFERENCES content_items (id) ON DELETE SET NULL,
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (thread_id, client_id) REFERENCES consultant_threads (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX consultant_messages_thread_idx ON consultant_messages (thread_id, created_at);
-- Uma análise da equipe por vez em cada cliente.
CREATE UNIQUE INDEX consultant_messages_running_idx ON consultant_messages (client_id) WHERE kind = 'team' AND status = 'running';

ALTER TABLE consultant_threads  ENABLE ROW LEVEL SECURITY;
ALTER TABLE consultant_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY consultant_threads_client ON consultant_threads FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY consultant_messages_client ON consultant_messages FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON consultant_threads, consultant_messages TO prisma_app;
