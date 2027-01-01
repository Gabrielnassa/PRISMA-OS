-- Propostas comerciais com contrato: a administração monta, o cliente lê e
-- aceita por um link, e o aceite vira o contrato do Financeiro.
CREATE TABLE proposals (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  -- Nulo enquanto quem recebe ainda não é cliente cadastrado.
  client_id        uuid,
  client_name      text NOT NULL CHECK (length(client_name) BETWEEN 2 AND 160),
  -- O que o cliente lê e aceita: itens, condições, dados das partes e cláusulas.
  content          jsonb NOT NULL,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'accepted', 'declined')),
  valid_until      date NOT NULL,
  token_hash       text UNIQUE,
  sent_at          timestamptz,
  opened_at        timestamptz,
  decided_at       timestamptz,
  decided_name     text CHECK (length(decided_name) <= 160),
  decided_document text CHECK (length(decided_document) <= 20),
  decided_ip       text CHECK (length(decided_ip) <= 64),
  decline_note     text CHECK (length(decline_note) <= 2000),
  -- Impressão digital do texto aceito: prova que nada mudou depois.
  content_hash     text,
  contracted_at    timestamptz,
  created_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'sent' OR token_hash IS NOT NULL),
  CHECK (status <> 'accepted' OR (decided_at IS NOT NULL AND content_hash IS NOT NULL)),
  CHECK (contracted_at IS NULL OR status = 'accepted'),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE SET NULL (client_id)
);
CREATE INDEX proposals_org_idx ON proposals (organization_id, created_at DESC);
CREATE TRIGGER proposals_touch BEFORE UPDATE ON proposals FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

ALTER TABLE proposals ENABLE ROW LEVEL SECURITY;
CREATE POLICY proposals_admin ON proposals FOR ALL
  USING (app_is_system() OR app_is_org_admin(organization_id))
  WITH CHECK (app_is_system() OR app_is_org_admin(organization_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON proposals TO prisma_app;
