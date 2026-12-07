import type { AppState } from '../store';
import type {
  BorradorRecurrente, DatosPlantillaRecurrente, Establecimiento, Factura, ItemCatalogo, LineaFactura,
  PlantillaRecurrente, PuntoEmision, TipoRetencion,
} from '../types';
import { calculateInvoiceLine, calculateInvoiceTotals, type InvoiceTotals } from './invoice';

/** Datos del catálogo que se necesitan para calcular y emitir facturas. */
export type DatosCatalogo = Pick<AppState,
  'establecimientos' | 'puntosEmision' | 'clientes' | 'datosFiscales' | 'tiposRetencion' | 'tiposImpuesto' |
  'tiposMoneda' | 'formasPago' | 'articulos' | 'servicios'>;

export const ZONA_HORARIA = 'America/Tegucigalpa';
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

const pad = (n: number, len: number) => String(n).padStart(len, '0');

/** Fecha de hoy (AAAA-MM-DD) en hora de Honduras, igual que el servidor. */
export function hoyHonduras(ahora: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONA_HORARIA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ahora);
}

export function periodoSiguiente(periodo: string): string {
  const [y, m] = periodo.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1, 2)}`;
}

/** Fecha programada de un mes. Si el mes es más corto, se usa su último día. */
export function fechaProgramada(periodo: string, dia: number): string {
  const [y, m] = periodo.split('-').map(Number);
  const ultimo = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${periodo}-${pad(Math.min(dia, ultimo), 2)}`;
}

/** "diciembre 2026" a partir de "2026-12". */
export function nombrePeriodo(periodo: string): string {
  const [y, m] = periodo.split('-').map(Number);
  return `${MESES[m - 1] ?? ''} ${y}`;
}

/** "7 dic 2026" a partir de "2026-12-07". */
export function fechaCorta(fecha: string): string {
  const [y, m, d] = fecha.split('-').map(Number);
  return `${d} ${(MESES[m - 1] ?? '').slice(0, 3)} ${y}`;
}

/**
 * Próxima fecha en que la plantilla generará un borrador, o null si no está activa.
 * El borrador de un mes se genera desde su día programado.
 */
export function proximaGeneracion(plantilla: Pick<PlantillaRecurrente, 'estado' | 'diaMes' | 'primerPeriodo'>, hoy: string): string | null {
  if (plantilla.estado !== 'activa') return null;
  const actual = hoy.slice(0, 7);
  let periodo = plantilla.primerPeriodo > actual ? plantilla.primerPeriodo : actual;
  if (periodo === actual && fechaProgramada(periodo, plantilla.diaMes) <= hoy) periodo = periodoSiguiente(periodo);
  return fechaProgramada(periodo, plantilla.diaMes);
}

/** Mes sugerido para empezar: este mes si su día aún no pasó, si no el siguiente. */
export function primerPeriodoSugerido(dia: number, hoy: string): string {
  const actual = hoy.slice(0, 7);
  return fechaProgramada(actual, dia) >= hoy ? actual : periodoSiguiente(actual);
}

/** Número fiscal con el mismo formato que la emisión manual: EEE-PPP-01-NNNNNNNN. */
export function numeroFactura(establecimientos: Establecimiento[], puntosEmision: PuntoEmision[], establecimientoId: string, puntoEmisionId: string, correlativo: number): string {
  const estIdx = establecimientos.findIndex(e => e.id === establecimientoId) + 1;
  const peIdx = puntosEmision.filter(pe => pe.establecimientoId === establecimientoId).findIndex(pe => pe.id === puntoEmisionId) + 1;
  return `${pad(estIdx, 3)}-${pad(peIdx, 3)}-01-${pad(correlativo, 8)}`;
}

export interface CalculoPlantilla {
  lineas: LineaFactura[];
  totales: InvoiceTotals;
  retencion: TipoRetencion | null;
}

/** Calcula líneas y totales con el catálogo, impuestos y retención actuales del cliente. */
export function calcularPlantilla(datos: DatosPlantillaRecurrente, catalogo: DatosCatalogo, crearId: () => string = () => crypto.randomUUID()): CalculoPlantilla {
  const cliente = catalogo.clientes.find(c => c.id === datos.clienteId);
  const df = catalogo.datosFiscales.find(d => d.clienteId === datos.clienteId);
  const retencion = df?.retencionId ? catalogo.tiposRetencion.find(r => r.id === df.retencionId) ?? null : null;
  const items: ItemCatalogo[] = [...catalogo.articulos, ...catalogo.servicios];
  const lineas = datos.lineas.map(linea => calculateInvoiceLine({
    id: crearId(), itemId: linea.itemId, cantidad: linea.cantidad, precio: linea.precio, descuento: linea.descuento,
    detalle: linea.detalle, clienteExento: cliente?.exentoImpuesto ?? false, items, tiposImpuesto: catalogo.tiposImpuesto,
  }));
  return { lineas, totales: calculateInvoiceTotals(lineas, catalogo.tiposImpuesto, retencion?.porcentaje), retencion };
}

/**
 * Problemas que impiden emitir una factura con estos datos. `correlativo` y `stockUsado`
 * permiten validar varias facturas seguidas antes de guardarlas.
 */
export function problemasEmision(
  datos: DatosPlantillaRecurrente, catalogo: DatosCatalogo, hoy: string,
  correlativo?: number, stockUsado: Map<string, number> = new Map(),
): string[] {
  const problemas: string[] = [];
  const cliente = catalogo.clientes.find(c => c.id === datos.clienteId);
  if (!cliente) problemas.push('El cliente ya no existe.');
  else if (!cliente.activo) problemas.push(`El cliente ${cliente.nombre} está inactivo.`);
  const est = catalogo.establecimientos.find(e => e.id === datos.establecimientoId);
  if (!est || !est.activo) problemas.push('El establecimiento no existe o está inactivo.');
  const pe = catalogo.puntosEmision.find(p => p.id === datos.puntoEmisionId);
  if (!pe || !pe.activo || pe.establecimientoId !== datos.establecimientoId) {
    problemas.push('El punto de emisión no existe o está inactivo.');
  } else {
    if (pe.fechaVigencia < hoy) problemas.push(`El CAI de ${pe.nombre} venció el ${fechaCorta(pe.fechaVigencia)}.`);
    const siguiente = correlativo ?? pe.correlativoActual;
    if (siguiente > pe.rangoHasta) problemas.push(`Se agotó el rango de correlativos de ${pe.nombre}.`);
  }
  if (!catalogo.tiposMoneda.some(m => m.id === datos.monedaId)) problemas.push('La moneda ya no existe.');
  const forma = catalogo.formasPago.find(f => f.id === datos.formaPagoId);
  if (!forma) problemas.push('La forma de pago ya no existe.');
  else if (forma.requiereReferencia && !datos.referenciaPago.trim()) problemas.push(`La forma de pago ${forma.nombre} requiere una referencia.`);
  if (datos.lineas.length === 0) problemas.push('No tiene líneas.');
  const pedido = new Map<string, number>();
  for (const linea of datos.lineas) {
    const item = catalogo.articulos.find(a => a.id === linea.itemId) ?? catalogo.servicios.find(s => s.id === linea.itemId);
    if (!item) { problemas.push('Uno de los productos o servicios ya no existe en el catálogo.'); continue; }
    if (!item.activo) problemas.push(`${item.descripcion} está inactivo en el catálogo.`);
    if (item.tipo === 'articulo') pedido.set(item.id, (pedido.get(item.id) ?? 0) + linea.cantidad);
  }
  for (const [id, cantidad] of pedido) {
    const art = catalogo.articulos.find(a => a.id === id)!;
    const disponible = art.stock - (stockUsado.get(id) ?? 0);
    if (cantidad > disponible) problemas.push(`Stock insuficiente de ${art.descripcion} (disponible: ${disponible}).`);
  }
  return problemas;
}

export interface Confirmacion { borrador: BorradorRecurrente; factura: Factura }
export interface Rechazo { borrador: BorradorRecurrente; problemas: string[] }

/**
 * Prepara las facturas de varios borradores en orden, asignando correlativos
 * consecutivos por punto de emisión. Los borradores con problemas se separan.
 */
export function prepararConfirmaciones(
  borradores: BorradorRecurrente[], catalogo: DatosCatalogo, hoy: string, usuarioId: string,
  crearId: () => string = () => crypto.randomUUID(),
): { listas: Confirmacion[]; rechazadas: Rechazo[] } {
  const correlativos = new Map(catalogo.puntosEmision.map(pe => [pe.id, pe.correlativoActual]));
  const stockUsado = new Map<string, number>();
  const listas: Confirmacion[] = [];
  const rechazadas: Rechazo[] = [];
  for (const borrador of borradores) {
    const datos = borrador.plantilla;
    const correlativo = correlativos.get(datos.puntoEmisionId);
    const problemas = problemasEmision(datos, catalogo, hoy, correlativo, stockUsado);
    if (problemas.length > 0 || correlativo === undefined) { rechazadas.push({ borrador, problemas }); continue; }
    const pe = catalogo.puntosEmision.find(p => p.id === datos.puntoEmisionId)!;
    const { lineas, totales, retencion } = calcularPlantilla(datos, catalogo, crearId);
    const factura: Factura = {
      id: crearId(),
      numero: numeroFactura(catalogo.establecimientos, catalogo.puntosEmision, datos.establecimientoId, datos.puntoEmisionId, correlativo),
      fecha: hoy,
      monedaId: datos.monedaId,
      establecimientoId: datos.establecimientoId,
      puntoEmisionId: datos.puntoEmisionId,
      clienteId: datos.clienteId,
      lineas,
      subtotal: totales.subtotal,
      descuento: totales.totalDescuentos,
      impuestos: totales.impuestos,
      retencionId: retencion?.id ?? null,
      retencionMonto: totales.retencionMonto,
      total: totales.total,
      estado: 'emitido',
      usuarioEmisorId: usuarioId,
      cai: pe.cai,
      rangoDesde: pe.rangoDesde,
      rangoHasta: pe.rangoHasta,
      fechaVigenciaCai: pe.fechaVigencia,
      formaPagoId: datos.formaPagoId,
      referenciaPago: datos.referenciaPago,
    };
    correlativos.set(datos.puntoEmisionId, correlativo + 1);
    for (const linea of datos.lineas) {
      if (catalogo.articulos.some(a => a.id === linea.itemId)) stockUsado.set(linea.itemId, (stockUsado.get(linea.itemId) ?? 0) + linea.cantidad);
    }
    listas.push({ borrador, factura });
  }
  return { listas, rechazadas };
}

/** Avisos sobre el CAI de un punto de emisión: vencido, por vencer o con pocos correlativos. */
export function avisoCai(pe: PuntoEmision | undefined, hoy: string): string | null {
  if (!pe) return null;
  if (pe.fechaVigencia < hoy) return `El CAI de ${pe.nombre} está vencido.`;
  if (pe.correlativoActual > pe.rangoHasta) return `${pe.nombre} no tiene correlativos disponibles.`;
  const dias = Math.round((Date.parse(pe.fechaVigencia) - Date.parse(hoy)) / 86_400_000);
  if (dias <= 30) return `El CAI de ${pe.nombre} vence el ${fechaCorta(pe.fechaVigencia)}.`;
  const restantes = pe.rangoHasta - pe.correlativoActual + 1;
  if (restantes <= 10) return `A ${pe.nombre} le quedan ${restantes} correlativos.`;
  return null;
}
