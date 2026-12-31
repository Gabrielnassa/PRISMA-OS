-- Login em duas etapas: senha e código do aplicativo autenticador (TOTP).

CREATE TABLE user_two_factor (
  user_id         uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  -- Segredo selado com a chave do servidor (APP_SECRET_KEY).
  secret_sealed   text NOT NULL,
  -- Nulo enquanto a pessoa não confirma o primeiro código.
  enabled_at      timestamptz,
  -- Último intervalo aceito: um código não vale duas vezes.
  last_step       bigint NOT NULL DEFAULT 0,
  recovery_hashes text[] NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Senha conferida, falta o código.
CREATE TABLE login_challenges (
  token_hash      text PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  email_hash      text NOT NULL,
  expires_at      timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_challenges_user_idx ON login_challenges (user_id);

ALTER TABLE user_two_factor  ENABLE ROW LEVEL SECURITY;
ALTER TABLE login_challenges ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_two_factor_system ON user_two_factor FOR ALL
  USING (app_is_system()) WITH CHECK (app_is_system());
CREATE POLICY login_challenges_system ON login_challenges FOR ALL
  USING (app_is_system()) WITH CHECK (app_is_system());
GRANT SELECT, INSERT, UPDATE, DELETE ON user_two_factor, login_challenges TO prisma_app;
