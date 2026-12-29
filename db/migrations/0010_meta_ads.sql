-- Campanhas (tráfego pago), só leitura: conexão da agência com a Meta, contas
-- de anúncios ligadas a um cliente, campanhas, conjuntos e anúncios, números
-- por dia, metas do cliente e o diagnóstico de cada campanha por dia.
--
-- A coluna platform só aceita 'meta' nesta etapa; Google Ads e TikTok Ads
-- entram ampliando os CHECKs numa migration própria.

-- Conexão da agência (não é de um cliente): login do Facebook ou token de usuário do sistema.
CREATE TABLE ad_connections (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  platform         text NOT NULL DEFAULT 'meta' CHECK (platform IN ('meta')),
  kind             text NOT NULL CHECK (kind IN ('user_login', 'system_user')),
  label            text NOT NULL DEFAULT '' CHECK (length(label) <= 300),
  external_user_id text NOT NULL CHECK (length(external_user_id) BETWEEN 1 AND 100),
  token_sealed     text NOT NULL,
  token_hint       text CHECK (length(token_hint) <= 20),
  scopes           text[] NOT NULL DEFAULT '{}',
  token_expires_at timestamptz,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reconnect')),
  last_error       text CHECK (length(last_error) <= 1000),
  -- Contas de anúncios que esta conexão enxerga (nome, moeda, fuso), para a escolha na tela.
  accounts         jsonb NOT NULL DEFAULT '[]'::jsonb,
  accounts_at      timestamptz,
  connected_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  connected_at     timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, platform, external_user_id),
  UNIQUE (id, organization_id)
);
CREATE TRIGGER ad_connections_touch BEFORE UPDATE ON ad_connections FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Login em andamento (vale 15 minutos, uso único). Separado de oauth_states, que é sempre de um cliente.
CREATE TABLE ad_oauth_states (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state_hash      text NOT NULL UNIQUE,
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  used_at         timestamptz
);

-- Conta de anúncios: pertence a um cliente só.
CREATE TABLE ad_accounts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL,
  client_id        uuid NOT NULL,
  connection_id    uuid,
  platform         text NOT NULL DEFAULT 'meta' CHECK (platform IN ('meta')),
  external_id      text NOT NULL CHECK (external_id ~ '^[0-9A-Za-z_-]{1,100}$'),
  name             text NOT NULL DEFAULT '' CHECK (length(name) <= 300),
  currency         text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  timezone         text NOT NULL DEFAULT 'America/Sao_Paulo' CHECK (length(timezone) <= 100),
  -- Dados de demonstração: nunca são sincronizados.
  is_demo          boolean NOT NULL DEFAULT false,
  sync_status      text NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending', 'syncing', 'ok', 'error')),
  -- Ponto em que a leitura parou, para continuar em outra fatia do worker.
  sync_state       jsonb,
  sync_lock_by     text,
  sync_lock_until  timestamptz,
  manual_sync_at   timestamptz,
  backfilled_at    timestamptz,
  last_synced_at   timestamptz,
  last_error       text CHECK (length(last_error) <= 1000),
  linked_by        uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, platform, external_id),
  UNIQUE (id, client_id),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE,
  FOREIGN KEY (connection_id, organization_id) REFERENCES ad_connections (id, organization_id) ON DELETE SET NULL (connection_id)
);
CREATE INDEX ad_accounts_client_idx ON ad_accounts (client_id);
CREATE TRIGGER ad_accounts_touch BEFORE UPDATE ON ad_accounts FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Campanha, conjunto ou anúncio.
CREATE TABLE ad_entities (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     uuid NOT NULL,
  client_id           uuid NOT NULL,
  ad_account_id       uuid NOT NULL,
  level               text NOT NULL CHECK (level IN ('campaign', 'adset', 'ad')),
  external_id         text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 100),
  parent_id           uuid,
  name                text NOT NULL DEFAULT '' CHECK (length(name) <= 500),
  status              text CHECK (length(status) <= 60),
  effective_status    text CHECK (length(effective_status) <= 60),
  objective           text CHECK (length(objective) <= 80),
  optimization_goal   text CHECK (length(optimization_goal) <= 80),
  result_type         text NOT NULL DEFAULT 'link_click' CHECK (length(result_type) <= 40),
  daily_budget        numeric(16, 2) CHECK (daily_budget >= 0),
  lifetime_budget     numeric(16, 2) CHECK (lifetime_budget >= 0),
  learning_stage      text CHECK (length(learning_stage) <= 40),
  learning_results    integer CHECK (learning_results >= 0),
  thumbnail_url       text CHECK (length(thumbnail_url) <= 4000),
  creative_title      text CHECK (length(creative_title) <= 1000),
  creative_body       text CHECK (length(creative_body) <= 5000),
  starts_at           timestamptz,
  ends_at             timestamptz,
  last_seen_at        timestamptz NOT NULL DEFAULT now(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ad_account_id, level, external_id),
  UNIQUE (id, client_id),
  UNIQUE (id, ad_account_id),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE,
  FOREIGN KEY (ad_account_id, client_id) REFERENCES ad_accounts (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (parent_id, ad_account_id) REFERENCES ad_entities (id, ad_account_id) ON DELETE CASCADE
);
CREATE INDEX ad_entities_org_level_idx ON ad_entities (organization_id, level);
CREATE INDEX ad_entities_parent_idx ON ad_entities (parent_id) WHERE parent_id IS NOT NULL;
CREATE TRIGGER ad_entities_touch BEFORE UPDATE ON ad_entities FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Números de um dia (no fuso da conta). A Meta corrige os últimos dias: cada leitura regrava a linha.
CREATE TABLE ad_metrics_daily (
  entity_id          uuid NOT NULL,
  date               date NOT NULL,
  organization_id    uuid NOT NULL,
  client_id          uuid NOT NULL,
  spend              numeric(16, 2) NOT NULL DEFAULT 0 CHECK (spend >= 0),
  impressions        bigint NOT NULL DEFAULT 0 CHECK (impressions >= 0),
  reach              bigint NOT NULL DEFAULT 0 CHECK (reach >= 0),
  frequency          numeric(12, 4) NOT NULL DEFAULT 0 CHECK (frequency >= 0),
  clicks             bigint NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  link_clicks        bigint NOT NULL DEFAULT 0 CHECK (link_clicks >= 0),
  landing_page_views bigint NOT NULL DEFAULT 0 CHECK (landing_page_views >= 0),
  results            numeric(16, 3) NOT NULL DEFAULT 0 CHECK (results >= 0),
  result_type        text NOT NULL CHECK (length(result_type) <= 40),
  conversion_value   numeric(16, 2) NOT NULL DEFAULT 0,
  video_3s           bigint NOT NULL DEFAULT 0 CHECK (video_3s >= 0),
  thruplays          bigint NOT NULL DEFAULT 0 CHECK (thruplays >= 0),
  -- Retorno original da Meta: {actions: {...}, values: {...}}.
  actions            jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Pessoas únicas em períodos que TERMINAM neste dia ({"7": n, "14": n, "28": n, "mes": n}).
  -- Alcance não se soma entre dias; por isso a Meta é consultada por período.
  reach_windows      jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_id, date),
  FOREIGN KEY (entity_id, client_id) REFERENCES ad_entities (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX ad_metrics_daily_client_idx ON ad_metrics_daily (client_id, date);

-- Meta do cliente. Vale para as campanhas que buscam o mesmo resultado, na mesma moeda.
CREATE TABLE client_ad_goals (
  client_id              uuid PRIMARY KEY,
  organization_id        uuid NOT NULL,
  result_type            text NOT NULL CHECK (length(result_type) <= 40),
  currency               text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  target_cost_per_result numeric(16, 2) CHECK (target_cost_per_result > 0),
  target_roas            numeric(10, 2) CHECK (target_roas > 0),
  monthly_budget         numeric(16, 2) CHECK (monthly_budget > 0),
  -- Regras do veredito alteradas para este cliente (o resto usa o padrão do sistema).
  thresholds             jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by             uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE TRIGGER client_ad_goals_touch BEFORE UPDATE ON client_ad_goals FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Diagnóstico calculado por regras: um por campanha e por dia.
CREATE TABLE ad_diagnoses (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  entity_id       uuid NOT NULL,
  -- Último dia completo avaliado, no fuso da conta.
  date            date NOT NULL,
  verdict         text NOT NULL CHECK (verdict IN ('boa', 'atencao', 'ruim', 'sem_dados')),
  basis           text NOT NULL CHECK (basis IN ('goal_cost', 'goal_roas', 'account_history', 'none')),
  summary         text NOT NULL CHECK (length(summary) <= 1000),
  signals         jsonb NOT NULL DEFAULT '[]'::jsonb,
  numbers         jsonb NOT NULL DEFAULT '{}'::jsonb,
  action          text NOT NULL CHECK (length(action) <= 40),
  recommendation  text NOT NULL CHECK (length(recommendation) <= 1000),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dismissed')),
  acted_by        uuid REFERENCES users (id) ON DELETE SET NULL,
  acted_at        timestamptz,
  -- Explicação da IA (opcional), sempre conferida contra os números acima.
  ai              jsonb,
  ai_attempts     integer NOT NULL DEFAULT 0 CHECK (ai_attempts >= 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entity_id, date),
  CHECK (status = 'open' OR acted_at IS NOT NULL),
  FOREIGN KEY (entity_id, client_id) REFERENCES ad_entities (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX ad_diagnoses_org_idx ON ad_diagnoses (organization_id, status, date DESC);
CREATE TRIGGER ad_diagnoses_touch BEFORE UPDATE ON ad_diagnoses FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

ALTER TABLE ad_connections   ENABLE ROW LEVEL SECURITY;
ALTER TABLE ad_oauth_states  ENABLE ROW LEVEL SECURITY;
ALTER TABLE ad_accounts      ENABLE ROW LEVEL SECURITY;
ALTER TABLE ad_entities      ENABLE ROW LEVEL SECURITY;
ALTER TABLE ad_metrics_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_ad_goals  ENABLE ROW LEVEL SECURITY;
ALTER TABLE ad_diagnoses     ENABLE ROW LEVEL SECURITY;

-- Conexão da agência (tem o token): só a administração; o worker lê em contexto de sistema.
CREATE POLICY ad_connections_admin ON ad_connections FOR ALL
  USING (app_is_system() OR app_is_org_admin(organization_id))
  WITH CHECK (app_is_system() OR app_is_org_admin(organization_id));
CREATE POLICY ad_oauth_states_own ON ad_oauth_states FOR ALL
  USING (app_is_system() OR (user_id = app_user_id() AND app_is_org_admin(organization_id)))
  WITH CHECK (app_is_system() OR (user_id = app_user_id() AND app_is_org_admin(organization_id)));

CREATE POLICY ad_accounts_client ON ad_accounts FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY ad_entities_client ON ad_entities FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY ad_metrics_daily_client ON ad_metrics_daily FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY client_ad_goals_client ON client_ad_goals FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY ad_diagnoses_client ON ad_diagnoses FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON ad_connections, ad_oauth_states, ad_accounts, ad_entities, ad_metrics_daily, client_ad_goals, ad_diagnoses TO prisma_app;
