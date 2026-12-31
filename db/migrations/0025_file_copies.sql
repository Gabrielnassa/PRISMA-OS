-- Cópia de segurança dos arquivos num segundo lugar: o que já foi copiado e
-- desde quando um arquivo sumiu do armazenamento principal.
CREATE TABLE file_copies (
  key           text PRIMARY KEY CHECK (length(key) BETWEEN 3 AND 500),
  size          bigint NOT NULL CHECK (size >= 0),
  copied_at     timestamptz NOT NULL DEFAULT now(),
  -- Apagado no PRISMA: a cópia fica mais 30 dias e depois também é apagada.
  missing_since timestamptz
);
CREATE INDEX file_copies_missing ON file_copies (missing_since) WHERE missing_since IS NOT NULL;

ALTER TABLE file_copies ENABLE ROW LEVEL SECURITY;
CREATE POLICY file_copies_system ON file_copies FOR ALL USING (app_is_system()) WITH CHECK (app_is_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON file_copies TO prisma_app;
