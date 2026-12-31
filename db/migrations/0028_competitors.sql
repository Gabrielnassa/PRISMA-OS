-- Concorrentes de cada cliente: números e posts públicos do Instagram lidos
-- pela consulta oficial da Meta, e os anúncios que a equipe viu na Biblioteca.
CREATE TABLE competitors (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  instagram       text CHECK (instagram ~ '^[a-z0-9._]{1,30}$'),
  website         text CHECK (length(website) <= 500),
  notes           text NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
  followers       integer CHECK (followers >= 0),
  synced_at       timestamptz,
  sync_error      text CHECK (length(sync_error) <= 1000),
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (client_id, instagram),
  UNIQUE (id, client_id, organization_id),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX competitors_org_idx ON competitors (organization_id, client_id);
CREATE TRIGGER competitors_touch BEFORE UPDATE ON competitors FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Um registro por dia lido, para mostrar quanto o perfil cresceu.
CREATE TABLE competitor_days (
  competitor_id   uuid NOT NULL,
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  day             date NOT NULL,
  followers       integer NOT NULL CHECK (followers >= 0),
  PRIMARY KEY (competitor_id, day),
  FOREIGN KEY (competitor_id, client_id, organization_id) REFERENCES competitors (id, client_id, organization_id) ON DELETE CASCADE
);

CREATE TABLE competitor_posts (
  competitor_id   uuid NOT NULL,
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  external_id     text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 200),
  kind            text NOT NULL DEFAULT '' CHECK (length(kind) <= 40),
  excerpt         text NOT NULL DEFAULT '' CHECK (length(excerpt) <= 300),
  permalink       text CHECK (length(permalink) <= 2000),
  posted_at       timestamptz NOT NULL,
  -- Nulo quando o perfil esconde as curtidas.
  likes           integer,
  comments        integer NOT NULL DEFAULT 0,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (competitor_id, external_id),
  FOREIGN KEY (competitor_id, client_id, organization_id) REFERENCES competitors (id, client_id, organization_id) ON DELETE CASCADE
);
CREATE INDEX competitor_posts_recent_idx ON competitor_posts (competitor_id, posted_at DESC);

CREATE TABLE competitor_ads (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competitor_id   uuid NOT NULL,
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  offer           text NOT NULL CHECK (length(offer) BETWEEN 1 AND 500),
  url             text CHECK (length(url) <= 2000),
  seen_on         date NOT NULL,
  -- Preenchida quando alguém confere e o anúncio não está mais no ar.
  gone_on         date CHECK (gone_on >= seen_on),
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (competitor_id, client_id, organization_id) REFERENCES competitors (id, client_id, organization_id) ON DELETE CASCADE
);
CREATE INDEX competitor_ads_idx ON competitor_ads (competitor_id, seen_on DESC);

ALTER TABLE competitors      ENABLE ROW LEVEL SECURITY;
ALTER TABLE competitor_days  ENABLE ROW LEVEL SECURITY;
ALTER TABLE competitor_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE competitor_ads   ENABLE ROW LEVEL SECURITY;
CREATE POLICY competitors_all ON competitors FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY competitor_days_all ON competitor_days FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY competitor_posts_all ON competitor_posts FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY competitor_ads_all ON competitor_ads FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON competitors, competitor_days, competitor_posts, competitor_ads TO prisma_app;
