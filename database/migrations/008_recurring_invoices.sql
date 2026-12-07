-- Facturas recurrentes: plantillas mensuales por cliente y borradores generados
-- automáticamente. Un borrador no consume correlativo ni CAI: la factura se crea
-- en la tabla invoices solo cuando el usuario lo confirma.
CREATE TABLE recurring_templates (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  customer_id uuid NOT NULL REFERENCES clients(id),
  status text NOT NULL CHECK (status IN ('activa', 'pausada', 'terminada')),
  day_of_month smallint NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
  start_period text NOT NULL CHECK (start_period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  payload jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recurring_templates_company_idx ON recurring_templates(company_id, status);

CREATE TABLE recurring_drafts (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  template_id uuid NOT NULL REFERENCES recurring_templates(id),
  period text NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  scheduled_date date NOT NULL,
  status text NOT NULL CHECK (status IN ('pendiente', 'confirmada', 'descartada')),
  payload jsonb NOT NULL,
  invoice_id uuid REFERENCES invoices(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES users(id),
  UNIQUE (template_id, period)
);
CREATE INDEX recurring_drafts_company_status_idx ON recurring_drafts(company_id, status, scheduled_date);
