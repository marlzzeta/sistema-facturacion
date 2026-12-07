import { z } from 'zod';

export const roles = ['administrador', 'facturador', 'auditor'] as const;
export type Role = typeof roles[number];
export type Permission = 'company:read' | 'company:write' | 'clients:read' | 'clients:write' | 'users:read' | 'users:write' | 'workspace:read' | 'workspace:write' | 'audit:read' | 'invoices:read' | 'invoices:write';
export const rolePermissions: Record<Role, readonly Permission[]> = {
  administrador: ['company:read', 'company:write', 'clients:read', 'clients:write', 'users:read', 'users:write', 'workspace:read', 'workspace:write', 'audit:read', 'invoices:read', 'invoices:write'],
  facturador: ['company:read', 'clients:read', 'clients:write', 'workspace:read', 'workspace:write', 'invoices:read', 'invoices:write'],
  auditor: ['company:read', 'clients:read', 'workspace:read', 'audit:read', 'invoices:read'],
};

export interface SessionUser {
  id: string;
  username: string;
  displayName: string;
  companyId: string;
  companyName: string;
  role: Role;
  permissions: readonly Permission[];
}

export interface SessionResponse {
  user: SessionUser;
  expiresAt: string;
  absoluteExpiresAt: string;
  csrfToken: string;
}

export const loginSchema = z.object({
  company: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
  username: z.string().trim().toLowerCase().min(3).max(100),
  password: z.string().min(1).max(128),
}).strict();

export const newUserSchema = z.object({
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9._@-]{3,100}$/),
  displayName: z.string().trim().min(1).max(150),
  password: z.string().min(15).max(128),
  role: z.enum(roles),
  employeeId: z.string().trim().min(1).max(100),
  active: z.boolean().default(true),
}).strict();

export const updateUserSchema = z.object({
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9._@-]{3,100}$/),
  displayName: z.string().trim().min(1).max(150),
  password: z.union([z.literal(''), z.string().min(15).max(128)]).default(''),
  role: z.enum(roles),
  employeeId: z.string().trim().min(1).max(100),
  active: z.boolean(),
  version: z.number().int().positive(),
}).strict();

export interface UserRecord {
  id: string;
  username: string;
  displayName: string;
  employeeId: string;
  role: Role;
  active: boolean;
  failedAttempts: number;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  version: number;
}

const workspaceCollection = z.array(z.record(z.string(), z.unknown())).max(5000);
export const workspaceDataSchema = z.object({
  establecimientos: workspaceCollection,
  puntosEmision: workspaceCollection,
  roles: workspaceCollection,
  empleados: workspaceCollection,
  datosFiscales: workspaceCollection,
  tiposImpuesto: workspaceCollection,
  tiposRetencion: workspaceCollection,
  tiposMoneda: workspaceCollection,
  formasPago: workspaceCollection,
  articulos: workspaceCollection,
  servicios: workspaceCollection,
}).strict();
export const updateWorkspaceSchema = z.object({
  data: workspaceDataSchema,
  version: z.number().int().nonnegative(),
}).strict();
export type WorkspaceData = z.infer<typeof workspaceDataSchema>;

const logoDataUrl = z.string()
  .max(2_800_000)
  .regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/, 'El logo debe ser PNG, JPG o WebP.');

const faviconDataUrl = z.string()
  .max(700_000)
  .regex(/^data:image\/(?:png|jpeg|webp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/]+={0,2}$/, 'El favicon debe ser PNG, JPG, WebP o ICO.');

export const companySchema = z.object({
  razonSocial: z.string().trim().min(1).max(200),
  rtn: z.union([z.literal(''), z.string().regex(/^\d{14}$/)]).default(''),
  direccion: z.string().trim().max(500).default(''),
  correo: z.union([z.literal(''), z.email().max(254)]).default(''),
  telefono: z.string().trim().max(30).default(''),
  resolucionFacturacion: z.string().trim().max(150).default(''),
  pieFactura: z.string().trim().max(500).default(''),
  logo: z.union([z.null(), z.literal(''), logoDataUrl]).default(null),
  // Logo del sistema (login y menú lateral). Si se omite, se conserva el valor actual.
  logoSistema: z.union([z.null(), z.literal(''), logoDataUrl]).optional(),
  // Pestaña del navegador. Si se omiten, se conservan los valores actuales.
  favicon: z.union([z.null(), z.literal(''), faviconDataUrl]).optional(),
  tituloPestana: z.string().trim().max(100).optional(),
  version: z.number().int().positive(),
}).strict();
export type CompanyInput = z.infer<typeof companySchema>;
export interface CompanyRecord extends Omit<CompanyInput, 'logo' | 'logoSistema' | 'favicon' | 'tituloPestana'> {
  id: string;
  logo: string | null;
  logoSistema: string | null;
  favicon: string | null;
  tituloPestana: string;
  updatedAt: string;
}

const optionalText = (max: number) => z.string().trim().max(max).default('');
export const clientSchema = z.object({
  nombre: z.string().trim().min(1).max(200),
  rtn: z.union([z.literal(''), z.string().regex(/^\d{14}$/)]).default(''),
  dni: optionalText(25),
  correo: z.union([z.literal(''), z.email().max(254)]).default(''),
  telefono: optionalText(30),
  direccion: optionalText(500),
  condicionPago: z.enum(['contado', 'credito']).default('contado'),
  // Decimal string at the API boundary; never accept floating-point money.
  limitCredito: z.string().regex(/^\d{1,12}(\.\d{1,2})?$/).default('0.00'),
  exentoImpuesto: z.boolean().default(false),
  activo: z.boolean().default(true),
}).strict();

export const updateClientSchema = clientSchema.extend({ version: z.number().int().positive() });
export type ClientInput = z.infer<typeof clientSchema>;
export interface ClientRecord extends ClientInput {
  id: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export const invoiceSchema = z.object({
  numero: z.string().trim().min(1).max(60),
  clienteId: z.string().uuid(),
  fecha: z.string().date(),
  total: z.string().regex(/^\d{1,12}(\.\d{1,2})?$/),
  estado: z.enum(['borrador', 'emitido', 'anulado']),
  payload: z.record(z.string(), z.unknown()),
}).strict();
export type InvoiceInput = z.infer<typeof invoiceSchema>;

// ── Facturas recurrentes ─────────────────────────────────────────────────────
const workspaceId = z.string().trim().min(1).max(100);
const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mes inválido (AAAA-MM).');
export const recurringLineSchema = z.object({
  itemId: workspaceId,
  cantidad: z.number().positive().max(1_000_000),
  precio: z.number().min(0).max(1_000_000_000_000),
  descuento: z.number().min(0).max(100).default(0),
  detalle: z.string().max(1000).default(''),
}).strict();
export const recurringTemplateSchema = z.object({
  clienteId: z.string().uuid(),
  establecimientoId: workspaceId,
  puntoEmisionId: workspaceId,
  monedaId: workspaceId,
  formaPagoId: workspaceId,
  referenciaPago: z.string().trim().max(200).default(''),
  diaMes: z.number().int().min(1).max(31),
  primerPeriodo: period,
  nota: z.string().trim().max(500).default(''),
  lineas: z.array(recurringLineSchema).min(1).max(100),
}).strict();
export const recurringStatuses = ['activa', 'pausada', 'terminada'] as const;
export const updateRecurringTemplateSchema = recurringTemplateSchema.extend({
  estado: z.enum(recurringStatuses),
  version: z.number().int().positive(),
}).strict();
export type RecurringTemplateInput = z.infer<typeof recurringTemplateSchema>;
export type RecurringLine = z.infer<typeof recurringLineSchema>;
export type RecurringStatus = typeof recurringStatuses[number];
export interface RecurringTemplateRecord extends RecurringTemplateInput {
  id: string;
  estado: RecurringStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export type RecurringDraftStatus = 'pendiente' | 'confirmada' | 'descartada';
export interface RecurringDraftRecord {
  id: string;
  plantillaId: string;
  periodo: string;
  fechaProgramada: string;
  estado: RecurringDraftStatus;
  /** Copia de la plantilla en el momento en que se generó el borrador. */
  plantilla: RecurringTemplateInput;
  facturaId: string | null;
  createdAt: string;
}
export const confirmDraftsSchema = z.object({
  items: z.array(z.object({ draftId: z.string().uuid(), invoice: invoiceSchema }).strict()).min(1).max(100),
}).strict();
export interface ApiErrorBody { error: { code: string; message: string; requestId: string } }
