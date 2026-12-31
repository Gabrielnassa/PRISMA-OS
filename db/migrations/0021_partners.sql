-- Parcerias de cada cliente: criadores de conteúdo (UGC), influenciadores e imprensa.

CREATE TABLE partners (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('ugc', 'influencer', 'press')),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  -- Perfil (@) ou, na imprensa, o veículo.
  handle          text NOT NULL DEFAULT '' CHECK (length(handle) <= 200),
  profile_url     text NOT NULL DEFAULT '' CHECK (length(profile_url) <= 500),
  audience        bigint CHECK (audience >= 0),
  topic           text NOT NULL DEFAULT '' CHECK (length(topic) <= 200),
  email           text CHECK (length(email) <= 300),
  phone           text CHECK (length(phone) <= 40),
  stage           text NOT NULL DEFAULT 'contatar' CHECK (stage IN ('contatar', 'contatado', 'negociando', 'fechado', 'entregue', 'recusado')),
  stage_changed_at timestamptz NOT NULL DEFAULT now(),
  fee             numeric(14, 2) CHECK (fee >= 0),
  next_step       text NOT NULL DEFAULT '' CHECK (length(next_step) <= 300),
  next_step_on    date,
  notes           text NOT NULL DEFAULT '' CHECK (length(notes) <= 4000),
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, client_id),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX partners_client_idx ON partners (client_id, stage);
CREATE TRIGGER partners_touch BEFORE UPDATE ON partners FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Autorização para usar a imagem ou o conteúdo de alguém: o quê, onde, até quando e a prova.
CREATE TABLE partner_authorizations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  partner_id      uuid NOT NULL,
  subject         text NOT NULL CHECK (length(subject) BETWEEN 1 AND 500),
  channels        text[] NOT NULL CHECK (cardinality(channels) > 0 AND channels <@ ARRAY['organico', 'anuncios', 'site', 'email', 'impresso', 'outros']),
  starts_on       date NOT NULL,
  -- Nulo: sem data de fim, como combinado no documento.
  ends_on         date CHECK (ends_on >= starts_on),
  -- Contrato, termo ou captura da conversa, guardado na Mídia do cliente.
  proof_media_id  uuid,
  proof_note      text NOT NULL DEFAULT '' CHECK (length(proof_note) <= 500),
  -- Encerrada pela equipe: o conteúdo saiu do ar ou a pessoa retirou a autorização.
  closed_at       timestamptz,
  closed_reason   text CHECK (closed_reason IN ('retirado', 'revogada')),
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (proof_media_id IS NOT NULL OR proof_note <> ''),
  CHECK ((closed_at IS NULL) = (closed_reason IS NULL)),
  FOREIGN KEY (partner_id, client_id) REFERENCES partners (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE,
  FOREIGN KEY (proof_media_id, client_id) REFERENCES media_assets (id, client_id)
);
CREATE INDEX partner_authorizations_partner_idx ON partner_authorizations (partner_id);
CREATE INDEX partner_authorizations_open_idx ON partner_authorizations (client_id, ends_on) WHERE closed_at IS NULL;

-- O que a parceria rendeu: vídeo entregue, post publicado ou matéria.
CREATE TABLE partner_deliveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  partner_id      uuid NOT NULL,
  title           text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  url             text NOT NULL DEFAULT '' CHECK (length(url) <= 1000),
  delivered_on    date NOT NULL,
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (partner_id, client_id) REFERENCES partners (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX partner_deliveries_partner_idx ON partner_deliveries (partner_id, delivered_on DESC);

ALTER TABLE partners               ENABLE ROW LEVEL SECURITY;
ALTER TABLE partner_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE partner_deliveries     ENABLE ROW LEVEL SECURITY;
CREATE POLICY partners_client ON partners FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY partner_authorizations_client ON partner_authorizations FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY partner_deliveries_client ON partner_deliveries FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON partners, partner_authorizations, partner_deliveries TO prisma_app;
