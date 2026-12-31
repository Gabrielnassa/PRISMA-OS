-- Anúncios criados na Meta pelo PRISMA: alguém pede, a administração aprova e o
-- anúncio nasce pausado, num conjunto que já existe.
CREATE TABLE ad_launches (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL,
  client_id        uuid NOT NULL,
  -- Textos copiados do criativo na hora do pedido: o que foi aprovado é o que sobe.
  creative_id      uuid,
  asset_id         uuid REFERENCES media_assets (id) ON DELETE SET NULL,
  -- Anúncio que serve de modelo: dele vêm conjunto, Página, Instagram, botão e destino.
  model_ad_id      uuid NOT NULL,
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  headline         text NOT NULL CHECK (length(headline) BETWEEN 1 AND 255),
  primary_text     text NOT NULL CHECK (length(primary_text) BETWEEN 1 AND 3000),
  description      text NOT NULL DEFAULT '' CHECK (length(description) <= 255),
  link             text CHECK (length(link) <= 2000),
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed', 'rejected')),
  -- Pessoas sem autorização para anúncio, quando o pedido foi confirmado mesmo assim.
  rights_note      text CHECK (length(rights_note) <= 2000),
  requested_by     uuid REFERENCES users (id) ON DELETE SET NULL,
  requested_at     timestamptz NOT NULL DEFAULT now(),
  decided_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  decided_at       timestamptz,
  finished_at      timestamptz,
  error            text CHECK (length(error) <= 1000),
  attempt          smallint NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  -- O que já foi criado na Meta: uma nova tentativa continua daqui, sem repetir.
  meta_image_hash  text CHECK (length(meta_image_hash) <= 200),
  meta_video_id    text CHECK (length(meta_video_id) <= 100),
  meta_creative_id text CHECK (length(meta_creative_id) <= 100),
  meta_ad_id       text CHECK (length(meta_ad_id) <= 100),
  CHECK (status IN ('pending', 'done') OR decided_at IS NOT NULL),
  CHECK (status <> 'done' OR meta_ad_id IS NOT NULL),
  FOREIGN KEY (creative_id, client_id) REFERENCES ad_creatives (id, client_id) ON DELETE SET NULL (creative_id),
  FOREIGN KEY (model_ad_id, client_id) REFERENCES ad_entities (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX ad_launches_org_idx ON ad_launches (organization_id, status, requested_at DESC);
CREATE INDEX ad_launches_creative_idx ON ad_launches (creative_id, requested_at DESC) WHERE creative_id IS NOT NULL;

ALTER TABLE ad_launches ENABLE ROW LEVEL SECURITY;
CREATE POLICY ad_launches_read ON ad_launches FOR SELECT
  USING (app_is_system() OR app_can_access_client(organization_id, client_id));
-- Quem tem acesso só cria um pedido em seu nome; decidir e executar é do sistema, depois de conferir o papel.
CREATE POLICY ad_launches_request ON ad_launches FOR INSERT
  WITH CHECK (app_is_system() OR (app_can_access_client(organization_id, client_id) AND requested_by = app_user_id() AND status = 'pending'));
CREATE POLICY ad_launches_system ON ad_launches FOR UPDATE USING (app_is_system()) WITH CHECK (app_is_system());
GRANT SELECT, INSERT, UPDATE ON ad_launches TO prisma_app;
