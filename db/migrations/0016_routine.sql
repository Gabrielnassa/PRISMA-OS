-- Resumo do dia e da semana por pessoa, e anúncios e leads no relatório do cliente.

-- Pontos ruins já avisados a cada pessoa: o resumo do dia só traz o que é novo.
CREATE TABLE digest_state (
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  finding_keys    text[] NOT NULL DEFAULT '{}',
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id)
);
ALTER TABLE digest_state ENABLE ROW LEVEL SECURITY;
CREATE POLICY digest_state_system ON digest_state FOR ALL
  USING (app_is_system()) WITH CHECK (app_is_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON digest_state TO prisma_app;

-- Links já enviados continuam sem investimento nem leads: só entra nos que a pessoa marcar.
ALTER TABLE report_links ADD COLUMN include_sales boolean NOT NULL DEFAULT false;
