-- Conta principal da agência: a única que vê a atividade das outras pessoas.
-- As demais continuam com o acesso do próprio papel (proprietário inclusive).
ALTER TABLE organizations ADD COLUMN principal_user_id uuid REFERENCES users (id) ON DELETE SET NULL;

UPDATE organizations o SET principal_user_id = (
  SELECT m.user_id FROM memberships m
  WHERE m.organization_id = o.id AND m.role = 'owner' AND m.deactivated_at IS NULL
  ORDER BY m.created_at, m.user_id LIMIT 1
);

CREATE FUNCTION app_is_principal(org uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM organizations o JOIN memberships m ON m.organization_id = o.id AND m.user_id = o.principal_user_id
    WHERE o.id = org AND o.principal_user_id = app_user_id() AND m.deactivated_at IS NULL
  )
$$;

-- Trocar a conta principal é operação do servidor, não de quem também administra.
CREATE FUNCTION protect_principal() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.principal_user_id IS DISTINCT FROM OLD.principal_user_id
     AND app_user_id() IS NOT NULL AND NOT app_is_system() THEN
    RAISE EXCEPTION 'A conta principal só muda pelo servidor' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER organizations_protect_principal BEFORE UPDATE ON organizations
  FOR EACH ROW EXECUTE FUNCTION protect_principal();

-- Atividade: a conta principal vê tudo; cada pessoa vê o que ela mesma fez; e
-- quem acessa o cliente vê a trilha da própria peça (versões e decisões).
DROP POLICY audit_logs_select ON audit_logs;
CREATE POLICY audit_logs_select ON audit_logs FOR SELECT
  USING (app_is_system()
         OR (organization_id IS NOT NULL AND app_is_principal(organization_id))
         OR (organization_id IS NOT NULL AND app_is_org_member(organization_id) AND actor_user_id = app_user_id())
         OR (client_id IS NOT NULL AND organization_id IS NOT NULL AND app_can_access_client(organization_id, client_id)
             AND (entity_type IN ('content_item', 'ai_run') OR metadata ? 'contentId')));
