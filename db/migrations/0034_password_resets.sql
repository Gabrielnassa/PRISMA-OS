-- Recuperação de senha pela tela: link por e-mail (uso único, uma hora) e
-- código do servidor (RECOVERY_CODE), que também vale uma vez.

CREATE TABLE password_resets (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  -- Preenchido só nos códigos do servidor: a linha fica para o código não valer de novo.
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX password_resets_user_idx ON password_resets (user_id);

ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY;
CREATE POLICY password_resets_system ON password_resets FOR ALL
  USING (app_is_system()) WITH CHECK (app_is_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON password_resets TO prisma_app;

-- Nenhuma conta vê a atividade das outras até alguém definir isso no servidor
-- (npm run atividade). O registro das ações continua como antes.
UPDATE organizations SET principal_user_id = NULL WHERE principal_user_id IS NOT NULL;
