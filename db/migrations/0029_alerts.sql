-- Problemas abertos de cada agência (sistema com falha, conta desconectada):
-- guarda o que já foi avisado, para avisar uma vez e dizer quando voltar.
CREATE TABLE open_alerts (
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  key             text NOT NULL CHECK (length(key) BETWEEN 1 AND 200),
  -- Nulo: problema da agência inteira.
  client_id       uuid,
  title           text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  first_seen_at   timestamptz NOT NULL,
  -- Nulo enquanto espera a segunda conferência.
  notified_at     timestamptz,
  PRIMARY KEY (organization_id, key),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
ALTER TABLE open_alerts ENABLE ROW LEVEL SECURITY;
CREATE POLICY open_alerts_system ON open_alerts FOR ALL
  USING (app_is_system()) WITH CHECK (app_is_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON open_alerts TO prisma_app;
