-- Funil e resultados: páginas de destino com endereço de recebimento, leads
-- (CRM) com histórico, números do mês de cada cliente e pesquisa de NPS.
--
-- Leads são dados pessoais (LGPD): contato só nas colunas de `leads`; o
-- histórico (`lead_events`) e a auditoria guardam apenas ids, etapas e nomes de
-- campos. Excluir o cliente apaga tudo em cascata.

-- Página de destino (landing page). O endereço de recebimento leva um token
-- secreto, do qual só o hash fica guardado.
CREATE TABLE landing_pages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  name            text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120),
  url             text NOT NULL CHECK (url ~ '^https?://' AND length(url) <= 2000),
  goal            text NOT NULL DEFAULT '' CHECK (length(goal) <= 200),
  cta_text        text NOT NULL DEFAULT '' CHECK (length(cta_text) <= 120),
  -- Texto de consentimento mostrado no formulário da página.
  consent_text    text NOT NULL DEFAULT '' CHECK (length(consent_text) <= 1000),
  active          boolean NOT NULL DEFAULT true,
  token_hash      text NOT NULL UNIQUE,
  token_at        timestamptz NOT NULL DEFAULT now(),
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, client_id),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX landing_pages_client_idx ON landing_pages (client_id, created_at DESC);
CREATE TRIGGER landing_pages_touch BEFORE UPDATE ON landing_pages FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Visitas por dia (horário de Brasília) e por texto do botão (CTA) em uso na
-- página naquele momento, para comparar versões.
CREATE TABLE landing_page_visits (
  landing_page_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  day             date NOT NULL,
  cta_text        text NOT NULL DEFAULT '' CHECK (length(cta_text) <= 120),
  visits          integer NOT NULL DEFAULT 0 CHECK (visits >= 0),
  PRIMARY KEY (landing_page_id, day, cta_text),
  FOREIGN KEY (landing_page_id, client_id) REFERENCES landing_pages (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX landing_page_visits_client_idx ON landing_page_visits (client_id, day);

CREATE TABLE leads (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL,
  client_id        uuid NOT NULL,
  name             text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  email            text CHECK (email = lower(email) AND position('@' in email) > 1 AND length(email) <= 254),
  -- Só dígitos, com código do país (55 para números do Brasil).
  phone            text CHECK (phone ~ '^[0-9]{8,15}$'),
  source           text NOT NULL DEFAULT 'other' CHECK (source IN (
                     'meta_ads', 'google_ads', 'other_ads', 'seo', 'social', 'referral', 'pr', 'ugc', 'email', 'direct', 'other')),
  entry            text NOT NULL CHECK (entry IN ('manual', 'import', 'form')),
  utm_source       text NOT NULL DEFAULT '' CHECK (length(utm_source) <= 200),
  utm_medium       text NOT NULL DEFAULT '' CHECK (length(utm_medium) <= 200),
  utm_campaign     text NOT NULL DEFAULT '' CHECK (length(utm_campaign) <= 200),
  utm_term         text NOT NULL DEFAULT '' CHECK (length(utm_term) <= 200),
  utm_content      text NOT NULL DEFAULT '' CHECK (length(utm_content) <= 200),
  campaign         text NOT NULL DEFAULT '' CHECK (length(campaign) <= 200),
  landing_page_id  uuid,
  cta_text         text NOT NULL DEFAULT '' CHECK (length(cta_text) <= 120),
  stage            text NOT NULL DEFAULT 'lead' CHECK (stage IN ('lead', 'mql', 'sql', 'cliente', 'perdido')),
  value            numeric(14, 2) CHECK (value >= 0),
  lost_reason      text NOT NULL DEFAULT '' CHECK (length(lost_reason) <= 300),
  owner_id         uuid REFERENCES users (id) ON DELETE SET NULL,
  notes            text NOT NULL DEFAULT '' CHECK (length(notes) <= 4000),
  consent_text     text NOT NULL DEFAULT '' CHECK (length(consent_text) <= 1000),
  consent_at       timestamptz,
  -- Momento em que o lead chegou a cada etapa.
  received_at      timestamptz NOT NULL DEFAULT now(),
  mql_at           timestamptz,
  sql_at           timestamptz,
  customer_at      timestamptz,
  lost_at          timestamptz,
  stage_changed_at timestamptz NOT NULL DEFAULT now(),
  anonymized_at    timestamptz,
  created_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, client_id),
  CHECK ((stage = 'perdido') = (lost_at IS NOT NULL)),
  CHECK (stage <> 'cliente' OR customer_at IS NOT NULL),
  CHECK (anonymized_at IS NULL OR (email IS NULL AND phone IS NULL AND notes = '')),
  FOREIGN KEY (landing_page_id, client_id) REFERENCES landing_pages (id, client_id) ON DELETE SET NULL (landing_page_id),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX leads_org_received_idx ON leads (organization_id, received_at DESC);
CREATE INDEX leads_client_received_idx ON leads (client_id, received_at DESC);
CREATE INDEX leads_landing_page_idx ON leads (landing_page_id) WHERE landing_page_id IS NOT NULL;
-- Um contato por cliente: o banco garante o que o serviço confere antes.
CREATE UNIQUE INDEX leads_client_email_key ON leads (client_id, email) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX leads_client_phone_key ON leads (client_id, phone) WHERE phone IS NOT NULL;
CREATE TRIGGER leads_touch BEFORE UPDATE ON leads FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Histórico do lead: quem fez o quê e quando. Sem dados de contato.
CREATE TABLE lead_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  lead_id         uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('created', 'stage', 'updated', 'resubmitted', 'anonymized')),
  from_stage      text CHECK (from_stage IN ('lead', 'mql', 'sql', 'cliente', 'perdido')),
  to_stage        text CHECK (to_stage IN ('lead', 'mql', 'sql', 'cliente', 'perdido')),
  -- Nomes dos campos alterados, nunca os valores.
  fields          text[] NOT NULL DEFAULT '{}',
  actor_id        uuid REFERENCES users (id) ON DELETE SET NULL,
  -- Hash da chave de idempotência do envio (página + chave): o reenvio não duplica.
  intake_hash     text UNIQUE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (lead_id, client_id) REFERENCES leads (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX lead_events_lead_idx ON lead_events (lead_id, created_at DESC);

-- Números do mês informados pela equipe. NULL = não informado (diferente de 0).
CREATE TABLE client_monthly_results (
  client_id              uuid NOT NULL,
  organization_id        uuid NOT NULL,
  month                  date NOT NULL CHECK (extract(day FROM month) = 1),
  ad_spend               numeric(14, 2) CHECK (ad_spend >= 0),
  ad_revenue             numeric(14, 2) CHECK (ad_revenue >= 0),
  team_cost              numeric(14, 2) CHECK (team_cost >= 0),
  tools_cost             numeric(14, 2) CHECK (tools_cost >= 0),
  agency_fee             numeric(14, 2) CHECK (agency_fee >= 0),
  sales_cost             numeric(14, 2) CHECK (sales_cost >= 0),
  revenue                numeric(14, 2) CHECK (revenue >= 0),
  gross_margin_pct       numeric(5, 2) CHECK (gross_margin_pct BETWEEN 0 AND 100),
  new_customers          integer CHECK (new_customers >= 0),
  active_customers_start integer CHECK (active_customers_start >= 0),
  cancelled_customers    integer CHECK (cancelled_customers >= 0),
  mrr                    numeric(14, 2) CHECK (mrr >= 0),
  updated_by             uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, month),
  CHECK (cancelled_customers <= active_customers_start),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX client_monthly_results_org_idx ON client_monthly_results (organization_id, month);

-- Pesquisa de NPS por link público: 'single' (uma resposta) ou 'collective'
-- (anônimo, uma resposta por navegador e limite por hora).
CREATE TABLE nps_surveys (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  title           text NOT NULL CHECK (length(trim(title)) BETWEEN 2 AND 120),
  kind            text NOT NULL CHECK (kind IN ('single', 'collective')),
  token_hash      text NOT NULL UNIQUE,
  expires_at      timestamptz NOT NULL,
  closed_at       timestamptz,
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, client_id),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX nps_surveys_client_idx ON nps_surveys (client_id, created_at DESC);

CREATE TABLE nps_responses (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  survey_id       uuid NOT NULL,
  score           smallint NOT NULL CHECK (score BETWEEN 0 AND 10),
  comment         text NOT NULL DEFAULT '' CHECK (length(comment) <= 2000),
  -- 'single' no link de uma resposta; no coletivo, hash do identificador do navegador.
  respondent      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (survey_id, respondent),
  FOREIGN KEY (survey_id, client_id) REFERENCES nps_surveys (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX nps_responses_client_idx ON nps_responses (client_id, created_at DESC);

-- Limite de uso dos endereços públicos (janela fixa). Sem IP: só o hash.
CREATE TABLE public_rate_limits (
  bucket       text NOT NULL CHECK (length(bucket) <= 200),
  window_start timestamptz NOT NULL,
  hits         integer NOT NULL DEFAULT 1,
  PRIMARY KEY (bucket, window_start)
);
CREATE INDEX public_rate_limits_window_idx ON public_rate_limits (window_start);

ALTER TABLE landing_pages          ENABLE ROW LEVEL SECURITY;
ALTER TABLE landing_page_visits    ENABLE ROW LEVEL SECURITY;
ALTER TABLE leads                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_events            ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_monthly_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE nps_surveys            ENABLE ROW LEVEL SECURITY;
ALTER TABLE nps_responses          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public_rate_limits     ENABLE ROW LEVEL SECURITY;

CREATE POLICY landing_pages_client ON landing_pages FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY landing_page_visits_client ON landing_page_visits FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY leads_client ON leads FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY lead_events_client ON lead_events FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY client_monthly_results_client ON client_monthly_results FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY nps_surveys_client ON nps_surveys FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY nps_responses_client ON nps_responses FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY public_rate_limits_system ON public_rate_limits FOR ALL
  USING (app_is_system()) WITH CHECK (app_is_system());

GRANT SELECT, INSERT, UPDATE, DELETE ON landing_pages, landing_page_visits, leads, lead_events,
  client_monthly_results, nps_surveys, nps_responses, public_rate_limits TO prisma_app;
