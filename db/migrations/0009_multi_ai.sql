-- Várias IAs: chaves por organização (criptografadas), qual IA faz cada tarefa
-- (com reserva), comparações às cegas e tarifas dos novos modelos.
--
-- As chaves chegam aqui já criptografadas pela aplicação com APP_SECRET_KEY,
-- que não fica no banco (mesmo cofre das chaves dos apps das redes).

CREATE TABLE ai_keys (
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  provider        text NOT NULL CHECK (provider IN ('anthropic', 'openai', 'gemini', 'muse')),
  key_sealed      text NOT NULL,
  key_hint        text NOT NULL CHECK (length(key_hint) <= 20),
  -- Nulo: o modelo padrão do sistema para esta IA.
  default_model   text CHECK (length(default_model) BETWEEN 2 AND 120),
  updated_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, provider)
);
CREATE TRIGGER ai_keys_touch BEFORE UPDATE ON ai_keys FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Escolha da administração para uma tarefa. Sem linha: escolha automática entre
-- as IAs conectadas. Modelo nulo: o padrão da IA.
CREATE TABLE ai_routes (
  organization_id   uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  task_key          text NOT NULL CHECK (task_key ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
  primary_provider  text NOT NULL CHECK (primary_provider IN ('anthropic', 'openai', 'gemini', 'muse')),
  primary_model     text CHECK (length(primary_model) BETWEEN 2 AND 120),
  fallback_provider text CHECK (fallback_provider IN ('anthropic', 'openai', 'gemini', 'muse')),
  fallback_model    text CHECK (length(fallback_model) BETWEEN 2 AND 120),
  updated_by        uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, task_key),
  CHECK (fallback_provider IS NOT NULL OR fallback_model IS NULL),
  -- A reserva cobre a queda da principal: precisa ser outra IA.
  CHECK (fallback_provider IS DISTINCT FROM primary_provider)
);
CREATE TRIGGER ai_routes_touch BEFORE UPDATE ON ai_routes FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Execução feita pela reserva: aponta para a tentativa da principal que falhou.
ALTER TABLE ai_runs ADD COLUMN fallback_of uuid REFERENCES ai_runs (id) ON DELETE SET NULL;
CREATE INDEX ai_runs_fallback_idx ON ai_runs (fallback_of) WHERE fallback_of IS NOT NULL;

-- Comparação às cegas: o mesmo pedido em 2 ou 3 modelos. Texto, custo e tempo de
-- cada candidata ficam em ai_runs; aqui, a letra que cada uma recebeu e o voto.
CREATE TABLE ai_comparisons (
  id              uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  task_key        text NOT NULL CHECK (length(task_key) BETWEEN 1 AND 80),
  request         jsonb NOT NULL DEFAULT '{}'::jsonb,
  chosen          text CHECK (chosen IN ('A', 'B', 'C')),
  voted_by        uuid REFERENCES users (id) ON DELETE SET NULL,
  voted_at        timestamptz,
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((chosen IS NULL) = (voted_at IS NULL)),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX ai_comparisons_org_idx ON ai_comparisons (organization_id, created_at DESC);

CREATE TABLE ai_comparison_candidates (
  comparison_id uuid NOT NULL REFERENCES ai_comparisons (id) ON DELETE CASCADE,
  label         text NOT NULL CHECK (label IN ('A', 'B', 'C')),
  provider      text NOT NULL CHECK (provider IN ('anthropic', 'openai', 'gemini', 'muse')),
  model         text NOT NULL CHECK (length(model) BETWEEN 2 AND 120),
  ai_run_id     uuid REFERENCES ai_runs (id) ON DELETE SET NULL,
  PRIMARY KEY (comparison_id, label),
  UNIQUE (comparison_id, provider, model)
);

ALTER TABLE ai_keys                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_routes                ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_comparisons           ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_comparison_candidates ENABLE ROW LEVEL SECURITY;

-- Chaves: só a administração (o servidor lê em contexto de sistema para chamar a IA).
CREATE POLICY ai_keys_admin ON ai_keys FOR ALL
  USING (app_is_system() OR app_is_org_admin(organization_id))
  WITH CHECK (app_is_system() OR app_is_org_admin(organization_id));

CREATE POLICY ai_routes_select ON ai_routes FOR SELECT
  USING (app_is_system() OR app_is_org_member(organization_id));
CREATE POLICY ai_routes_write ON ai_routes FOR ALL
  USING (app_is_system() OR app_is_org_admin(organization_id))
  WITH CHECK (app_is_system() OR app_is_org_admin(organization_id));

CREATE POLICY ai_comparisons_client ON ai_comparisons FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
-- Candidatas seguem a comparação (a consulta abaixo passa pela RLS dela).
CREATE POLICY ai_comparison_candidates_client ON ai_comparison_candidates FOR ALL
  USING (app_is_system() OR EXISTS (SELECT 1 FROM ai_comparisons c WHERE c.id = comparison_id))
  WITH CHECK (app_is_system() OR EXISTS (SELECT 1 FROM ai_comparisons c WHERE c.id = comparison_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON ai_keys, ai_routes, ai_comparisons, ai_comparison_candidates TO prisma_app;

-- Tarifas para organizações existentes (as novas recebem as mesmas em
-- DEFAULT_PRICES). Páginas oficiais lidas em 29/12/2026. Sem vigência informada,
-- vale a partir de agora. O Gemini tem duas: até 31/12/2026 e a partir de 2027.
INSERT INTO provider_prices (organization_id, provider, model, input_usd_per_mtok, output_usd_per_mtok, cache_read_usd_per_mtok, cache_write_usd_per_mtok, effective_from, source)
SELECT o.id, m.provider, m.model, m.input, m.output, m.cache_read, m.cache_write, coalesce(m.starts, now()), m.source
FROM organizations o
CROSS JOIN (VALUES
  ('anthropic', 'claude-opus-5-6', 4.00::numeric, 20.00::numeric, 0.20::numeric, 5.00::numeric, NULL::timestamptz,
   'Página oficial da Anthropic, lida em 29/12/2026: https://platform.claude.com/docs/en/about-claude/pricing'),
  ('anthropic', 'claude-sonnet-5-6', 2.00, 10.00, 0.10, 2.50, NULL,
   'Página oficial da Anthropic, lida em 29/12/2026: https://platform.claude.com/docs/en/about-claude/pricing'),
  ('anthropic', 'claude-sonnet-5-5', 2.00, 10.00, 0.10, 2.50, NULL,
   'Página oficial da Anthropic, lida em 29/12/2026 (reserva do Sonnet 5.6 em recusas): https://platform.claude.com/docs/en/about-claude/pricing'),
  ('anthropic', 'claude-sonnet-5', 2.00, 10.00, 0.20, 2.50, NULL,
   'Página oficial da Anthropic, lida em 29/12/2026 (reserva do Sonnet 5.6 em recusas): https://platform.claude.com/docs/en/about-claude/pricing'),
  ('anthropic', 'claude-haiku-5-5', 0.10, 0.50, 0.01, 0.125, NULL,
   'Página oficial da Anthropic, lida em 29/12/2026, para pedidos de até 100 mil tokens (acima disso custa 5 vezes mais): https://platform.claude.com/docs/en/about-claude/pricing'),
  ('muse', 'muse-spark-1.3', 1.25, 4.25, 0.15, NULL, NULL,
   'Página oficial da Meta, lida em 29/12/2026: https://dev.meta.ai/docs/pricing-rate-limits'),
  ('gemini', 'gemini-3.8-flash', 0.75, 3.75, 0.075, NULL, '2026-01-01T00:00:00Z',
   'Página oficial do Google, lida em 29/12/2026, preço até 31/12/2026: https://aistudio.google.com/docs/pricing'),
  ('gemini', 'gemini-3.8-flash', 1.50, 7.50, 0.15, NULL, '2027-01-01T00:00:00Z',
   'Página oficial do Google, lida em 29/12/2026, preço a partir de 01/01/2027: https://aistudio.google.com/docs/pricing')
) AS m (provider, model, input, output, cache_read, cache_write, starts, source)
WHERE NOT EXISTS (
  SELECT 1 FROM provider_prices p WHERE p.organization_id = o.id AND p.provider = m.provider AND p.model = m.model
);
