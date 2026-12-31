-- Campanhas do Google Ads e do TikTok Ads na mesma estrutura das da Meta (só leitura).

ALTER TABLE ad_connections DROP CONSTRAINT ad_connections_platform_check;
ALTER TABLE ad_connections ADD CONSTRAINT ad_connections_platform_check CHECK (platform IN ('meta', 'google', 'tiktok'));
ALTER TABLE ad_accounts DROP CONSTRAINT ad_accounts_platform_check;
ALTER TABLE ad_accounts ADD CONSTRAINT ad_accounts_platform_check CHECK (platform IN ('meta', 'google', 'tiktok'));

-- O login passa a dizer de qual plataforma é; o do Google usa PKCE (o verificador fica criptografado).
ALTER TABLE ad_oauth_states
  ADD COLUMN platform text NOT NULL DEFAULT 'meta' CHECK (platform IN ('meta', 'google', 'tiktok')),
  ADD COLUMN verifier_sealed text;

-- O app do TikTok for Business (anúncios) é outro, diferente do app que publica no TikTok.
ALTER TABLE integration_apps DROP CONSTRAINT integration_apps_provider_check;
ALTER TABLE integration_apps ADD CONSTRAINT integration_apps_provider_check
  CHECK (provider IN ('meta', 'tiktok', 'tiktok_ads', 'google', 'smtp'));

-- Pesquisa do Google: parte das buscas possíveis em que a campanha apareceu e o que perdeu (0 a 1).
-- Nulo nas outras plataformas e nas campanhas fora da pesquisa.
ALTER TABLE ad_metrics_daily
  ADD COLUMN search_share       numeric(7, 6) CHECK (search_share BETWEEN 0 AND 1),
  ADD COLUMN search_lost_budget numeric(7, 6) CHECK (search_lost_budget BETWEEN 0 AND 1),
  ADD COLUMN search_lost_rank   numeric(7, 6) CHECK (search_lost_rank BETWEEN 0 AND 1);

-- Termos que as pessoas buscaram e que mostraram o anúncio, somados nos últimos 30 dias.
-- Cada leitura troca a lista inteira da conta.
CREATE TABLE ad_search_terms (
  entity_id        uuid NOT NULL,
  term             text NOT NULL CHECK (length(term) BETWEEN 1 AND 500),
  organization_id  uuid NOT NULL,
  client_id        uuid NOT NULL,
  -- Situação do termo: já é palavra-chave, já foi negativado ou nenhum dos dois.
  status           text NOT NULL DEFAULT 'NONE' CHECK (length(status) <= 40),
  since            date NOT NULL,
  until            date NOT NULL,
  spend            numeric(16, 2) NOT NULL DEFAULT 0 CHECK (spend >= 0),
  impressions      bigint NOT NULL DEFAULT 0 CHECK (impressions >= 0),
  clicks           bigint NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  conversions      numeric(16, 3) NOT NULL DEFAULT 0 CHECK (conversions >= 0),
  conversion_value numeric(16, 2) NOT NULL DEFAULT 0,
  PRIMARY KEY (entity_id, term),
  FOREIGN KEY (entity_id, client_id) REFERENCES ad_entities (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
ALTER TABLE ad_search_terms ENABLE ROW LEVEL SECURITY;
CREATE POLICY ad_search_terms_client ON ad_search_terms FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON ad_search_terms TO prisma_app;
