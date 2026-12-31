-- Histórico de posts do perfil (inclusive os feitos fora do PRISMA), lido da
-- rede para calcular o melhor dia e horário de cada cliente. Guarda só o
-- necessário para a conta: data, interações e o começo da legenda.

CREATE TABLE social_posts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   uuid NOT NULL,
  client_id         uuid NOT NULL,
  social_account_id uuid NOT NULL,
  external_id       text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 300),
  kind              text NOT NULL DEFAULT '' CHECK (length(kind) <= 40),
  excerpt           text NOT NULL DEFAULT '' CHECK (length(excerpt) <= 200),
  permalink         text CHECK (length(permalink) <= 2000),
  posted_at         timestamptz NOT NULL,
  interactions      integer NOT NULL CHECK (interactions >= 0),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (social_account_id, external_id),
  FOREIGN KEY (social_account_id, client_id) REFERENCES social_accounts (id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX social_posts_client_idx ON social_posts (client_id, posted_at DESC);

ALTER TABLE social_accounts
  ADD COLUMN history_synced_at timestamptz,
  ADD COLUMN history_error     text CHECK (length(history_error) <= 1000);

ALTER TABLE social_posts ENABLE ROW LEVEL SECURITY;
CREATE POLICY social_posts_client ON social_posts FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON social_posts TO prisma_app;

-- Ligar outro perfil no lugar do atual: o histórico do antigo não serve para o novo.
CREATE FUNCTION social_accounts_reset_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM social_posts WHERE social_account_id = NEW.id;
  NEW.history_synced_at := NULL;
  NEW.history_error := NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER social_accounts_history BEFORE UPDATE OF external_id ON social_accounts
  FOR EACH ROW WHEN (OLD.external_id IS DISTINCT FROM NEW.external_id) EXECUTE FUNCTION social_accounts_reset_history();
