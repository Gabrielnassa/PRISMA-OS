-- Mudanças em campanhas da Meta (pausar, religar, verba diária), sempre com a
-- aprovação registrada de uma pessoa da administração.
CREATE TABLE ad_actions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  entity_id       uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('pause', 'resume', 'budget')),
  status          text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'running', 'done', 'failed', 'rejected', 'unknown')),
  -- Como estava na Meta na hora do pedido. Se mudar até a aprovação, nada é aplicado.
  before_status   text NOT NULL CHECK (length(before_status) <= 60),
  before_budget   numeric(16, 2) CHECK (before_budget > 0),
  new_budget      numeric(16, 2) CHECK (new_budget > 0),
  reason          text NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
  requested_by    uuid REFERENCES users (id) ON DELETE SET NULL,
  requested_at    timestamptz NOT NULL DEFAULT now(),
  decided_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  decided_at      timestamptz,
  finished_at     timestamptz,
  error           text CHECK (length(error) <= 1000),
  CHECK ((kind = 'budget') = (new_budget IS NOT NULL)),
  CHECK (kind <> 'budget' OR before_budget IS NOT NULL),
  CHECK (status = 'pending' OR decided_at IS NOT NULL),
  FOREIGN KEY (entity_id, client_id) REFERENCES ad_entities (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
-- Uma mudança em andamento por campanha, conjunto ou anúncio.
CREATE UNIQUE INDEX ad_actions_open_idx ON ad_actions (entity_id) WHERE status IN ('pending', 'running', 'unknown');
CREATE INDEX ad_actions_org_idx ON ad_actions (organization_id, status, requested_at DESC);

ALTER TABLE ad_actions ENABLE ROW LEVEL SECURITY;
CREATE POLICY ad_actions_read ON ad_actions FOR SELECT
  USING (app_is_system() OR app_can_access_client(organization_id, client_id));
-- Quem tem acesso ao cliente só consegue criar um pedido em seu nome; decidir e aplicar é do sistema, depois de conferir o papel.
CREATE POLICY ad_actions_request ON ad_actions FOR INSERT
  WITH CHECK (app_is_system() OR (app_can_access_client(organization_id, client_id) AND requested_by = app_user_id() AND status = 'pending'));
CREATE POLICY ad_actions_system ON ad_actions FOR UPDATE USING (app_is_system()) WITH CHECK (app_is_system());
GRANT SELECT, INSERT, UPDATE ON ad_actions TO prisma_app;
