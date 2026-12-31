-- MCP: o Claude (ou outro assistente) conectado ao PRISMA OS por OAuth. Cada
-- pessoa autoriza com o próprio login; o acesso segue o papel e os clientes
-- dela. Códigos e chaves ficam só como hash.

-- Aplicativos que pediram registro (RFC 7591). Públicos: não têm segredo.
CREATE TABLE mcp_clients (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  redirect_uris text[] NOT NULL CHECK (cardinality(redirect_uris) BETWEEN 1 AND 10),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);

-- Autorização dada por uma pessoa a um aplicativo.
CREATE TABLE mcp_connections (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_id       uuid NOT NULL REFERENCES mcp_clients (id) ON DELETE CASCADE,
  scopes          text[] NOT NULL CHECK (cardinality(scopes) >= 1 AND scopes <@ ARRAY['ler', 'escrever']),
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_used_at    timestamptz,
  revoked_at      timestamptz
);
CREATE INDEX mcp_connections_user_idx ON mcp_connections (user_id, organization_id) WHERE revoked_at IS NULL;

-- Código de autorização: 5 minutos, uso único, preso ao PKCE e ao endereço de retorno.
CREATE TABLE mcp_codes (
  code_hash      text PRIMARY KEY,
  connection_id  uuid NOT NULL REFERENCES mcp_connections (id) ON DELETE CASCADE,
  redirect_uri   text NOT NULL,
  code_challenge text NOT NULL,
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz
);

-- Acesso (curto) e renovação (longa). Usar de novo uma renovação já trocada revoga a conexão.
CREATE TABLE mcp_tokens (
  token_hash    text PRIMARY KEY,
  connection_id uuid NOT NULL REFERENCES mcp_connections (id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('access', 'refresh')),
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mcp_tokens_connection_idx ON mcp_tokens (connection_id);

ALTER TABLE mcp_clients     ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_codes       ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_tokens      ENABLE ROW LEVEL SECURITY;
CREATE POLICY mcp_clients_system ON mcp_clients FOR ALL USING (app_is_system()) WITH CHECK (app_is_system());
CREATE POLICY mcp_codes_system ON mcp_codes FOR ALL USING (app_is_system()) WITH CHECK (app_is_system());
CREATE POLICY mcp_tokens_system ON mcp_tokens FOR ALL USING (app_is_system()) WITH CHECK (app_is_system());
CREATE POLICY mcp_connections_own ON mcp_connections FOR ALL
  USING (app_is_system() OR user_id = app_user_id() OR app_is_org_admin(organization_id))
  WITH CHECK (app_is_system() OR user_id = app_user_id() OR app_is_org_admin(organization_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON mcp_clients, mcp_connections, mcp_codes, mcp_tokens TO prisma_app;
