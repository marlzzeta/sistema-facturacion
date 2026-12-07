import { randomUUID } from 'node:crypto';
import type { Database, Sql } from '../db/database.js';
import type {
  InvoiceInput, RecurringDraftRecord, RecurringStatus, RecurringTemplateInput, RecurringTemplateRecord,
} from '../../shared/contracts.js';
import { audit } from '../audit.js';
import { ApiError } from '../errors.js';
import { insertInvoice } from '../invoices/service.js';

/** Zona horaria de la operación: los días de facturación se cuentan en hora de Honduras. */
export const BUSINESS_TIME_ZONE = 'America/Tegucigalpa';

/** Fecha de hoy (AAAA-MM-DD) en la zona horaria del negocio. */
export function businessToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** Día programado de un periodo (AAAA-MM). Si el mes es más corto, se usa su último día. */
export function scheduledDateFor(period: string, dayOfMonth: number): string {
  const [year, month] = period.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${period}-${String(Math.min(dayOfMonth, lastDay)).padStart(2, '0')}`;
}

type TemplateRow = {
  id: string; customer_id: string; status: RecurringStatus; day_of_month: number; start_period: string;
  payload: RecurringTemplateInput; version: number; created_at: string | Date; updated_at: string | Date;
};
type DraftRow = {
  id: string; template_id: string; period: string; scheduled_date: string | Date; status: RecurringDraftRecord['estado'];
  payload: RecurringTemplateInput; invoice_id: string | null; created_at: string | Date;
};

const iso = (value: string | Date) => (value instanceof Date ? value.toISOString() : value);
const dateOnly = (value: string | Date) => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));

const templateColumns = 'id, customer_id, status, day_of_month, start_period, payload, version, created_at, updated_at';
const draftColumns = 'id, template_id, period, scheduled_date::text AS scheduled_date, status, payload, invoice_id, created_at';

function toTemplate(row: TemplateRow): RecurringTemplateRecord {
  return { ...row.payload, id: row.id, estado: row.status, version: row.version, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at) };
}

function toDraft(row: DraftRow): RecurringDraftRecord {
  return {
    id: row.id, plantillaId: row.template_id, periodo: row.period, fechaProgramada: dateOnly(row.scheduled_date),
    estado: row.status, plantilla: row.payload, facturaId: row.invoice_id, createdAt: iso(row.created_at),
  };
}

async function assertClientOfCompany(tx: Sql, companyId: string, clientId: string) {
  const result = await tx.query('SELECT 1 FROM clients WHERE company_id=$1 AND id=$2', [companyId, clientId]);
  if (!result.rows[0]) throw new ApiError(422, 'CLIENT_NOT_FOUND', 'El cliente seleccionado no existe.');
}

export async function listTemplates(db: Database, companyId: string) {
  const result = await db.query<TemplateRow>(`SELECT ${templateColumns} FROM recurring_templates WHERE company_id=$1 ORDER BY created_at DESC, id`, [companyId]);
  return result.rows.map(toTemplate);
}

export async function createTemplate(db: Database, companyId: string, actorId: string, input: RecurringTemplateInput, requestId: string) {
  return db.transaction(async tx => {
    await assertClientOfCompany(tx, companyId, input.clienteId);
    const id = randomUUID();
    const result = await tx.query<TemplateRow>(`INSERT INTO recurring_templates(id, company_id, customer_id, status, day_of_month, start_period, payload, created_by)
      VALUES ($1,$2,$3,'activa',$4,$5,$6::jsonb,$7) RETURNING ${templateColumns}`,
    [id, companyId, input.clienteId, input.diaMes, input.primerPeriodo, JSON.stringify(input), actorId]);
    await audit(tx, { companyId, actorId, action: 'recurring.template.create', entityId: id, requestId });
    return toTemplate(result.rows[0]);
  });
}

export async function updateTemplate(
  db: Database, companyId: string, actorId: string, id: string,
  input: RecurringTemplateInput & { estado: RecurringStatus; version: number }, requestId: string,
) {
  const { estado, version, ...payload } = input;
  return db.transaction(async tx => {
    const current = await tx.query<TemplateRow>(`SELECT ${templateColumns} FROM recurring_templates WHERE company_id=$1 AND id=$2 FOR UPDATE`, [companyId, id]);
    const row = current.rows[0];
    if (!row) throw new ApiError(404, 'TEMPLATE_NOT_FOUND', 'Plantilla no encontrada.');
    if (row.version !== version) throw new ApiError(409, 'STALE_WRITE', 'La plantilla cambió en otra sesión. Actualiza la página.');
    if (row.status === 'terminada') throw new ApiError(422, 'TEMPLATE_ENDED', 'Esta plantilla ya fue terminada y no se puede modificar.');
    await assertClientOfCompany(tx, companyId, payload.clienteId);
    const updated = await tx.query<TemplateRow>(`UPDATE recurring_templates
      SET customer_id=$1, status=$2, day_of_month=$3, start_period=$4, payload=$5::jsonb, version=version+1, updated_at=now()
      WHERE company_id=$6 AND id=$7 RETURNING ${templateColumns}`,
    [payload.clienteId, estado, payload.diaMes, payload.primerPeriodo, JSON.stringify(payload), companyId, id]);
    if (estado === 'terminada') {
      // Terminar una plantilla descarta los borradores que seguían pendientes.
      await tx.query(`UPDATE recurring_drafts SET status='descartada', resolved_at=now(), resolved_by=$1
        WHERE company_id=$2 AND template_id=$3 AND status='pendiente'`, [actorId, companyId, id]);
    }
    await audit(tx, { companyId, actorId, action: 'recurring.template.update', entityId: id, requestId, metadata: { estado } });
    return toTemplate(updated.rows[0]);
  });
}

/**
 * Crea el borrador del mes actual para cada plantilla activa cuyo día ya llegó.
 * Es idempotente: la restricción UNIQUE(template_id, period) impide duplicados.
 * Sin companyId, procesa todas las empresas (uso del proceso diario).
 */
export async function generateDueDrafts(db: Database, options: { companyId?: string; today?: string; requestId: string }) {
  const today = options.today ?? businessToday();
  const period = today.slice(0, 7);
  const params: unknown[] = [period];
  let filter = '';
  if (options.companyId) { params.push(options.companyId); filter = ' AND company_id=$2'; }
  const templates = await db.query<TemplateRow & { company_id: string }>(
    `SELECT ${templateColumns}, company_id FROM recurring_templates WHERE status='activa' AND start_period <= $1${filter}`, params,
  );
  let created = 0;
  for (const template of templates.rows) {
    const scheduled = scheduledDateFor(period, template.day_of_month);
    if (scheduled > today) continue;
    await db.transaction(async tx => {
      const id = randomUUID();
      const inserted = await tx.query<{ id: string }>(`INSERT INTO recurring_drafts(id, company_id, template_id, period, scheduled_date, status, payload)
        VALUES ($1,$2,$3,$4,$5,'pendiente',$6::jsonb) ON CONFLICT (template_id, period) DO NOTHING RETURNING id`,
      [id, template.company_id, template.id, period, scheduled, JSON.stringify(template.payload)]);
      if (inserted.rows[0]) {
        created++;
        await audit(tx, { companyId: template.company_id, action: 'recurring.draft.generate', entityId: id, requestId: options.requestId, metadata: { periodo: period } });
      }
    });
  }
  return { created, period };
}

export async function listDrafts(db: Database, companyId: string, status: RecurringDraftRecord['estado'] = 'pendiente') {
  const result = await db.query<DraftRow>(`SELECT ${draftColumns} FROM recurring_drafts WHERE company_id=$1 AND status=$2 ORDER BY scheduled_date, created_at, id`, [companyId, status]);
  return result.rows.map(toDraft);
}

/**
 * Confirma borradores creando sus facturas en una sola transacción: si una falla
 * (por ejemplo, número duplicado), no se confirma ninguna.
 */
export async function confirmDrafts(db: Database, companyId: string, actorId: string, items: { draftId: string; invoice: InvoiceInput }[], requestId: string) {
  const ids = new Set(items.map(item => item.draftId));
  if (ids.size !== items.length) throw new ApiError(422, 'DUPLICATE_DRAFT', 'Un borrador aparece más de una vez.');
  return db.transaction(async tx => {
    const invoices: unknown[] = [];
    for (const item of items) {
      const result = await tx.query<{ status: string; payload: RecurringTemplateInput }>('SELECT status, payload FROM recurring_drafts WHERE company_id=$1 AND id=$2 FOR UPDATE', [companyId, item.draftId]);
      const draft = result.rows[0];
      if (!draft) throw new ApiError(404, 'DRAFT_NOT_FOUND', 'Borrador no encontrado.');
      if (draft.status !== 'pendiente') throw new ApiError(409, 'DRAFT_RESOLVED', 'Uno de los borradores ya fue confirmado o descartado. Actualiza la página.');
      if (draft.payload.clienteId !== item.invoice.clienteId) throw new ApiError(422, 'DRAFT_MISMATCH', 'La factura no corresponde al cliente del borrador.');
      const invoice = await insertInvoice(tx, companyId, actorId, item.invoice, requestId) as { id: string };
      await tx.query(`UPDATE recurring_drafts SET status='confirmada', invoice_id=$1, resolved_at=now(), resolved_by=$2 WHERE company_id=$3 AND id=$4`,
        [invoice.id, actorId, companyId, item.draftId]);
      await audit(tx, { companyId, actorId, action: 'recurring.draft.confirm', entityId: item.draftId, requestId });
      invoices.push(invoice);
    }
    return invoices;
  });
}

export async function discardDraft(db: Database, companyId: string, actorId: string, id: string, requestId: string) {
  return db.transaction(async tx => {
    const result = await tx.query<DraftRow>(`UPDATE recurring_drafts SET status='descartada', resolved_at=now(), resolved_by=$1
      WHERE company_id=$2 AND id=$3 AND status='pendiente' RETURNING ${draftColumns}`, [actorId, companyId, id]);
    if (!result.rows[0]) throw new ApiError(409, 'DRAFT_RESOLVED', 'El borrador ya no está pendiente.');
    await audit(tx, { companyId, actorId, action: 'recurring.draft.discard', entityId: id, requestId });
    return toDraft(result.rows[0]);
  });
}
