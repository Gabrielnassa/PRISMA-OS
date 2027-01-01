-- Seguidores de cada perfil ligado, um número por dia, para mostrar no
-- relatório quanto o perfil cresceu. Guarda pelo perfil (e não pela conexão):
-- desconectar e conectar de novo não perde o histórico.
CREATE TABLE follower_days (
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  network         text NOT NULL CHECK (network IN ('instagram', 'facebook', 'tiktok', 'youtube')),
  external_id     text NOT NULL,
  day             date NOT NULL,
  label           text NOT NULL DEFAULT '' CHECK (length(label) <= 300),
  followers       integer NOT NULL CHECK (followers >= 0),
  PRIMARY KEY (client_id, network, external_id, day),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
ALTER TABLE social_accounts ADD COLUMN followers_checked_at timestamptz;

ALTER TABLE follower_days ENABLE ROW LEVEL SECURITY;
CREATE POLICY follower_days_client ON follower_days FOR ALL
  USING (app_is_system() OR app_can_access_client(organization_id, client_id))
  WITH CHECK (app_is_system() OR app_can_access_client(organization_id, client_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON follower_days TO prisma_app;
