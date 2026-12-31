-- Financeiro da agência: contrato de cada cliente, cobranças, despesas e a
-- cotação usada para os custos de IA (em dólar). Só a administração acessa.
CREATE TABLE client_contracts (
  client_id       uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  monthly_fee     numeric(12, 2) NOT NULL CHECK (monthly_fee > 0),
  -- Em mês mais curto, vence no último dia.
  due_day         smallint NOT NULL CHECK (due_day BETWEEN 1 AND 31),
  starts_on       date NOT NULL,
  ends_on         date CHECK (ends_on >= starts_on),
  notes           text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  updated_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);

CREATE TABLE client_charges (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  client_id       uuid NOT NULL,
  -- Mensalidade: o mês a que se refere. Cobrança avulsa: nulo.
  month           date CHECK (month = date_trunc('month', month)::date),
  description     text NOT NULL CHECK (length(description) BETWEEN 1 AND 200),
  amount          numeric(12, 2) NOT NULL CHECK (amount > 0),
  due_on          date NOT NULL,
  paid_on         date,
  cancelled_at    timestamptz,
  -- Avisos já dados, para não repetir todo dia.
  warned_due      boolean NOT NULL DEFAULT false,
  warned_overdue  boolean NOT NULL DEFAULT false,
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (client_id, month),
  CHECK (paid_on IS NULL OR cancelled_at IS NULL),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX client_charges_due_idx ON client_charges (organization_id, due_on);
CREATE TRIGGER client_charges_touch BEFORE UPDATE ON client_charges FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE agency_expenses (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  -- Nulo: despesa geral da agência.
  client_id       uuid,
  description     text NOT NULL CHECK (length(description) BETWEEN 1 AND 200),
  amount          numeric(12, 2) NOT NULL CHECK (amount > 0),
  starts_month    date NOT NULL CHECK (starts_month = date_trunc('month', starts_month)::date),
  -- Mensal: último mês em que conta (nulo enquanto continuar). Única: igual ao primeiro.
  ends_month      date CHECK (ends_month = date_trunc('month', ends_month)::date AND ends_month >= starts_month),
  created_by      uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (client_id, organization_id) REFERENCES clients (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX agency_expenses_org_idx ON agency_expenses (organization_id, starts_month);

CREATE TABLE finance_settings (
  organization_id uuid PRIMARY KEY REFERENCES organizations (id) ON DELETE CASCADE,
  usd_brl         numeric(8, 4) CHECK (usd_brl > 0),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE client_contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_charges   ENABLE ROW LEVEL SECURITY;
ALTER TABLE agency_expenses  ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY client_contracts_admin ON client_contracts FOR ALL
  USING (app_is_system() OR app_is_org_admin(organization_id)) WITH CHECK (app_is_system() OR app_is_org_admin(organization_id));
CREATE POLICY client_charges_admin ON client_charges FOR ALL
  USING (app_is_system() OR app_is_org_admin(organization_id)) WITH CHECK (app_is_system() OR app_is_org_admin(organization_id));
CREATE POLICY agency_expenses_admin ON agency_expenses FOR ALL
  USING (app_is_system() OR app_is_org_admin(organization_id)) WITH CHECK (app_is_system() OR app_is_org_admin(organization_id));
CREATE POLICY finance_settings_admin ON finance_settings FOR ALL
  USING (app_is_system() OR app_is_org_admin(organization_id)) WITH CHECK (app_is_system() OR app_is_org_admin(organization_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON client_contracts, client_charges, agency_expenses, finance_settings TO prisma_app;
