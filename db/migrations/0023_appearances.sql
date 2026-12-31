-- Quem aparece em cada peça ou arquivo, para conferir a autorização antes de publicar.
-- Marcar a foto ou o vídeo vale para todas as peças que usam o arquivo.

CREATE TABLE partner_appearances (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  partner_id      uuid NOT NULL,
  content_item_id uuid,
  media_asset_id  uuid,
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(content_item_id, media_asset_id) = 1),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE,
  FOREIGN KEY (partner_id, client_id) REFERENCES partners (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (content_item_id, client_id) REFERENCES content_items (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (media_asset_id, client_id) REFERENCES media_assets (id, client_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX partner_appearances_content_key ON partner_appearances (content_item_id, partner_id) WHERE content_item_id IS NOT NULL;
CREATE UNIQUE INDEX partner_appearances_media_key ON partner_appearances (media_asset_id, partner_id) WHERE media_asset_id IS NOT NULL;
CREATE INDEX partner_appearances_partner_idx ON partner_appearances (partner_id);
CREATE INDEX partner_appearances_client_idx ON partner_appearances (client_id);

ALTER TABLE partner_appearances ENABLE ROW LEVEL SECURITY;
CREATE POLICY partner_appearances_client ON partner_appearances FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON partner_appearances TO prisma_app;
