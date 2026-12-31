-- Criativos de anúncio feitos com IA: variações de texto a partir de uma
-- campanha (ou de um pedido), imagens e vídeos de cada uma, e a aprovação.
-- Nada aqui vai para a Meta sozinho: a equipe baixa e sobe o anúncio.

CREATE TABLE ad_creatives (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  -- Campanha que motivou o pedido (some da relação se a campanha for apagada).
  campaign_id     uuid,
  -- Variações pedidas juntas.
  batch_id        uuid NOT NULL,
  position        smallint NOT NULL DEFAULT 1 CHECK (position BETWEEN 1 AND 10),
  angle           text NOT NULL CHECK (length(angle) BETWEEN 1 AND 200),
  hypothesis      text NOT NULL DEFAULT '' CHECK (length(hypothesis) <= 1000),
  headline        text NOT NULL CHECK (length(headline) BETWEEN 1 AND 255),
  primary_text    text NOT NULL CHECK (length(primary_text) BETWEEN 1 AND 3000),
  description     text NOT NULL DEFAULT '' CHECK (length(description) <= 255),
  -- O que a imagem mostra e como ela se move no vídeo.
  visual          text NOT NULL CHECK (length(visual) BETWEEN 1 AND 3000),
  motion          text NOT NULL DEFAULT '' CHECK (length(motion) <= 1500),
  -- Números do texto que não estão nos dados do cliente nem da campanha.
  to_check        text[] NOT NULL DEFAULT '{}',
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'discarded')),
  decided_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  decided_at      timestamptz,
  ai_run_id       uuid REFERENCES ai_runs (id) ON DELETE SET NULL,
  is_demo         boolean NOT NULL DEFAULT false,
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, client_id),
  UNIQUE (batch_id, position),
  CHECK ((status = 'draft') = (decided_at IS NULL)),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE,
  FOREIGN KEY (campaign_id, client_id) REFERENCES ad_entities (id, client_id) ON DELETE SET NULL (campaign_id)
);
CREATE INDEX ad_creatives_client_idx ON ad_creatives (client_id, created_at DESC);
CREATE INDEX ad_creatives_campaign_idx ON ad_creatives (campaign_id, created_at DESC) WHERE campaign_id IS NOT NULL;
CREATE TRIGGER ad_creatives_touch BEFORE UPDATE ON ad_creatives FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE creative_media (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  creative_id     uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('image', 'video')),
  ratio           text NOT NULL CHECK (ratio IN ('1:1', '4:5', '9:16')),
  seconds         smallint CHECK (seconds BETWEEN 3 AND 15),
  provider        text NOT NULL CHECK (length(provider) BETWEEN 1 AND 40),
  model           text NOT NULL CHECK (length(model) BETWEEN 1 AND 120),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed')),
  -- Imagem que o vídeo anima.
  source_media_id uuid REFERENCES creative_media (id) ON DELETE SET NULL,
  -- Fotos do cliente usadas como referência.
  reference_ids   uuid[] NOT NULL DEFAULT '{}',
  asset_id        uuid REFERENCES media_assets (id) ON DELETE SET NULL,
  ai_run_id       uuid REFERENCES ai_runs (id) ON DELETE SET NULL,
  error           text CHECK (length(error) <= 2000),
  requested_by    uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  CHECK ((kind = 'video') = (seconds IS NOT NULL)),
  FOREIGN KEY (creative_id, client_id) REFERENCES ad_creatives (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX creative_media_creative_idx ON creative_media (creative_id, created_at DESC);

ALTER TABLE ad_creatives   ENABLE ROW LEVEL SECURITY;
ALTER TABLE creative_media ENABLE ROW LEVEL SECURITY;
CREATE POLICY ad_creatives_client ON ad_creatives FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
CREATE POLICY creative_media_client ON creative_media FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON ad_creatives, creative_media TO prisma_app;

-- Tarifas dos modelos de imagem e vídeo (iguais às de DEFAULT_PRICES).
INSERT INTO provider_prices (organization_id, provider, model, input_usd_per_mtok, output_usd_per_mtok, source)
SELECT o.id, m.provider, m.model, m.input, m.output, m.source
FROM organizations o
CROSS JOIN (VALUES
  ('gemini', 'gemini-nano-banana-3', 1.50::numeric, 30.00::numeric,
   'Página oficial do Google, lida em 31/12/2026 (saída = imagem; cerca de US$ 0,05 por imagem em 2K): https://aistudio.google.com/docs/pricing'),
  ('gemini', 'gemini-omni-1.2-flash', 1.50, 12.00,
   'Página oficial do Google, lida em 31/12/2026 (saída = vídeo; 5.792 tokens por segundo em 720p, cerca de US$ 0,07 por segundo): https://aistudio.google.com/docs/pricing'),
  ('openai', 'gpt-image-2.6-flare', 8.00, 30.00,
   'Página oficial da OpenAI, lida em 31/12/2026 (entrada de imagem US$ 8, de texto US$ 5; saída = imagem): https://developers.openai.com/api/docs/pricing')
) AS m (provider, model, input, output, source)
WHERE NOT EXISTS (
  SELECT 1 FROM provider_prices p WHERE p.organization_id = o.id AND p.provider = m.provider AND p.model = m.model
);
