-- A mesma peça (ou o mesmo vídeo) nunca fica duas vezes na fila da mesma conta,
-- mesmo que duas pessoas agendem ao mesmo tempo.
-- Repetições que já estivessem na fila: fica a que sai primeiro.
UPDATE publications p SET status = 'cancelled'
WHERE p.status = 'scheduled' AND EXISTS (
  SELECT 1 FROM publications q
  WHERE q.id <> p.id AND q.social_account_id = p.social_account_id AND q.status IN ('scheduled', 'publishing')
    AND (q.content_item_id = p.content_item_id OR q.media_asset_id = p.media_asset_id)
    AND (q.status = 'publishing' OR (q.scheduled_at, q.id) < (p.scheduled_at, p.id))
);

CREATE UNIQUE INDEX publications_queue_content ON publications (social_account_id, content_item_id)
  WHERE content_item_id IS NOT NULL AND status IN ('scheduled', 'publishing');
CREATE UNIQUE INDEX publications_queue_media ON publications (social_account_id, media_asset_id)
  WHERE media_asset_id IS NOT NULL AND status IN ('scheduled', 'publishing');
