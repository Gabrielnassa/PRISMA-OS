-- SEO: números do Google Search Console (só leitura).

-- Conexão da agência com o Search Console. Uma por conta Google.
CREATE TABLE seo_connections (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  label            text NOT NULL DEFAULT '' CHECK (length(label) <= 300),
  external_user_id text NOT NULL CHECK (length(external_user_id) BETWEEN 1 AND 100),
  token_sealed     text NOT NULL,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reconnect')),
  last_error       text CHECK (length(last_error) <= 1000),
  -- Endereços dos sites que esta conta enxerga, para a escolha na tela.
  sites            text[] NOT NULL DEFAULT '{}',
  connected_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  connected_at     timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, external_user_id),
  UNIQUE (id, organization_id)
);
CREATE TRIGGER seo_connections_touch BEFORE UPDATE ON seo_connections FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Login em andamento (vale 15 minutos, uso único).
CREATE TABLE seo_oauth_states (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state_hash      text NOT NULL UNIQUE,
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  verifier_sealed text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  used_at         timestamptz
);

-- Site de um cliente. Cada cliente tem um; cada site é de um cliente só.
CREATE TABLE seo_sites (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL UNIQUE,
  connection_id   uuid,
  -- Como o Search Console escreve: https://www.exemplo.com.br/ ou sc-domain:exemplo.com.br
  site_url        text NOT NULL CHECK (length(site_url) BETWEEN 4 AND 500),
  -- Dados de demonstração: nunca são lidos do Google.
  is_demo         boolean NOT NULL DEFAULT false,
  sync_status     text NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending', 'ok', 'error')),
  last_synced_at  timestamptz,
  last_error      text CHECK (length(last_error) <= 1000),
  manual_sync_at  timestamptz,
  -- Último dia com números fechados pelo Google (costuma atrasar 2 a 3 dias).
  data_until      date,
  linked_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, site_url),
  UNIQUE (id, client_id),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE,
  FOREIGN KEY (connection_id, organization_id) REFERENCES seo_connections (id, organization_id) ON DELETE SET NULL (connection_id)
);
CREATE TRIGGER seo_sites_touch BEFORE UPDATE ON seo_sites FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Totais por dia. `ai`: só as aparições nas respostas por IA do Google (já contadas em `all`).
CREATE TABLE seo_daily (
  site_id         uuid NOT NULL,
  date            date NOT NULL,
  scope           text NOT NULL CHECK (scope IN ('all', 'ai')),
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  clicks          bigint NOT NULL CHECK (clicks >= 0),
  impressions     bigint NOT NULL CHECK (impressions >= 0),
  -- O Google não informa posição nas respostas por IA.
  position        numeric(8, 3) CHECK (position >= 0),
  PRIMARY KEY (site_id, scope, date),
  FOREIGN KEY (site_id, client_id) REFERENCES seo_sites (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);

-- Buscas e páginas somadas nos últimos 28 dias, com os 28 anteriores ao lado. Cada leitura troca a lista inteira.
CREATE TABLE seo_rows (
  site_id          uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('query', 'page')),
  value            text NOT NULL CHECK (length(value) BETWEEN 1 AND 2000),
  organization_id  uuid NOT NULL,
  client_id        uuid NOT NULL,
  clicks           bigint NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  impressions      bigint NOT NULL DEFAULT 0 CHECK (impressions >= 0),
  position         numeric(8, 3) CHECK (position >= 0),
  prev_clicks      bigint NOT NULL DEFAULT 0 CHECK (prev_clicks >= 0),
  prev_impressions bigint NOT NULL DEFAULT 0 CHECK (prev_impressions >= 0),
  prev_position    numeric(8, 3) CHECK (prev_position >= 0),
  -- Só nas buscas: as páginas do site que mais aparecem nela, da maior para a menor.
  pages            jsonb NOT NULL DEFAULT '[]'::jsonb,
  FOREIGN KEY (site_id, client_id) REFERENCES seo_sites (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
-- md5: endereço longo não cabe num índice comum.
CREATE UNIQUE INDEX seo_rows_key ON seo_rows (site_id, kind, md5(value));

ALTER TABLE seo_connections  ENABLE ROW LEVEL SECURITY;
ALTER TABLE seo_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE seo_sites        ENABLE ROW LEVEL SECURITY;
ALTER TABLE seo_daily        ENABLE ROW LEVEL SECURITY;
ALTER TABLE seo_rows         ENABLE ROW LEVEL SECURITY;

-- Conexão da agência (tem o acesso): só a administração; o worker lê em contexto de sistema.
CREATE POLICY seo_connections_admin ON seo_connections FOR ALL
  USING (app_is_system() OR app_is_org_admin(organization_id))
  WITH CHECK (app_is_system() OR app_is_org_admin(organization_id));
CREATE POLICY seo_oauth_states_own ON seo_oauth_states FOR ALL
  USING (app_is_system() OR (user_id = app_user_id() AND app_is_org_admin(organization_id)))
  WITH CHECK (app_is_system() OR (user_id = app_user_id() AND app_is_org_admin(organization_id)));
CREATE POLICY seo_sites_client ON seo_sites FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY seo_daily_client ON seo_daily FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY seo_rows_client ON seo_rows FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON seo_connections, seo_oauth_states, seo_sites, seo_daily, seo_rows TO prisma_app;
