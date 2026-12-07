import { describe, expect, it } from 'vitest';
import { initialState } from '../store';
import type { BorradorRecurrente, DatosPlantillaRecurrente } from '../types';
import {
  avisoCai, calcularPlantilla, fechaProgramada, hoyHonduras, numeroFactura, prepararConfirmaciones,
  primerPeriodoSugerido, problemasEmision, proximaGeneracion,
} from './recurring';

const datos = (overrides: Partial<DatosPlantillaRecurrente> = {}): DatosPlantillaRecurrente => ({
  clienteId: 'cli00003', establecimientoId: 'est00001', puntoEmisionId: 'pe000001', monedaId: 'mon00001', formaPagoId: 'fp000001',
  referenciaPago: '', diaMes: 1, primerPeriodo: '2026-12', nota: '',
  lineas: [{ itemId: 'srv00001', cantidad: 1, precio: 1000, descuento: 0, detalle: 'Mensualidad' }],
  ...overrides,
});
const borrador = (id: string, d = datos()): BorradorRecurrente => ({
  id, plantillaId: 'tpl-' + id, periodo: '2026-12', fechaProgramada: '2026-12-01', estado: 'pendiente', plantilla: d, facturaId: null, createdAt: '',
});
let seq = 0;
const ids = () => `id-${++seq}`;

describe('fechas de facturas recurrentes', () => {
  it('ajusta el día al último del mes', () => {
    expect(fechaProgramada('2027-02', 31)).toBe('2027-02-28');
    expect(fechaProgramada('2027-04', 31)).toBe('2027-04-30');
  });

  it('usa la hora de Honduras', () => {
    expect(hoyHonduras(new Date('2027-01-01T05:59:00Z'))).toBe('2026-12-31');
  });

  it('calcula la próxima generación', () => {
    expect(proximaGeneracion({ estado: 'activa', diaMes: 1, primerPeriodo: '2026-12' }, '2026-12-07')).toBe('2027-01-01');
    expect(proximaGeneracion({ estado: 'activa', diaMes: 15, primerPeriodo: '2026-12' }, '2026-12-07')).toBe('2026-12-15');
    expect(proximaGeneracion({ estado: 'activa', diaMes: 5, primerPeriodo: '2027-03' }, '2026-12-07')).toBe('2027-03-05');
    expect(proximaGeneracion({ estado: 'activa', diaMes: 31, primerPeriodo: '2026-12' }, '2027-01-31')).toBe('2027-02-28');
    expect(proximaGeneracion({ estado: 'pausada', diaMes: 1, primerPeriodo: '2026-12' }, '2026-12-07')).toBeNull();
  });

  it('sugiere el primer mes según el día elegido', () => {
    expect(primerPeriodoSugerido(1, '2026-12-07')).toBe('2027-01');
    expect(primerPeriodoSugerido(7, '2026-12-07')).toBe('2026-12');
    expect(primerPeriodoSugerido(20, '2026-12-07')).toBe('2026-12');
  });
});

describe('cálculo y confirmación', () => {
  it('usa el mismo formato de número que la emisión manual', () => {
    expect(numeroFactura(initialState.establecimientos, initialState.puntosEmision, 'est00002', 'pe000004', 37)).toBe('002-002-01-00000037');
  });

  it('aplica impuesto, exención y retención del cliente', () => {
    const normal = calcularPlantilla(datos(), initialState, ids);
    expect(normal.totales.total).toBe(1150);
    const conRetencion = calcularPlantilla(datos({ clienteId: 'cli00001' }), initialState, ids);
    expect(conRetencion.retencion?.porcentaje).toBe(1);
    expect(conRetencion.totales.total).toBe(1138.5);
    const exento = calcularPlantilla(datos({ clienteId: 'cli00002' }), initialState, ids);
    expect(exento.totales.impuestos).toEqual([]);
  });

  it('detecta CAI vencido, rango agotado y stock insuficiente', () => {
    expect(problemasEmision(datos({ establecimientoId: 'est00002', puntoEmisionId: 'pe000004' }), initialState, '2026-12-07').join(' ')).toMatch(/venció/);
    const agotado = { ...initialState, puntosEmision: initialState.puntosEmision.map(pe => pe.id === 'pe000001' ? { ...pe, correlativoActual: 501 } : pe) };
    expect(problemasEmision(datos(), agotado, '2026-12-07').join(' ')).toMatch(/agotó/);
    const stock = datos({ lineas: [{ itemId: 'art00001', cantidad: 30, precio: 1, descuento: 0, detalle: '' }] });
    expect(problemasEmision(stock, initialState, '2026-12-07').join(' ')).toMatch(/Stock insuficiente/);
    expect(problemasEmision(datos(), initialState, '2026-12-07')).toEqual([]);
    expect(problemasEmision(datos({ formaPagoId: 'fp000003' }), initialState, '2026-12-07').join(' ')).toMatch(/referencia/);
  });

  it('asigna correlativos consecutivos y separa los borradores con problemas', () => {
    const vencido = borrador('c', datos({ establecimientoId: 'est00002', puntoEmisionId: 'pe000004' }));
    const { listas, rechazadas } = prepararConfirmaciones([borrador('a'), vencido, borrador('b')], initialState, '2026-12-07', 'usr', ids);
    expect(listas.map(l => l.factura.numero)).toEqual(['001-001-01-00000001', '001-001-01-00000002']);
    expect(listas[0].factura).toMatchObject({ fecha: '2026-12-07', estado: 'emitido', cai: initialState.puntosEmision[0].cai, total: 1150, usuarioEmisorId: 'usr' });
    expect(rechazadas.map(r => r.borrador.id)).toEqual(['c']);
  });

  it('el stock se descuenta entre borradores del mismo lote', () => {
    const linea = { itemId: 'art00001', cantidad: 20, precio: 1, descuento: 0, detalle: '' };
    const { listas, rechazadas } = prepararConfirmaciones([borrador('a', datos({ lineas: [linea] })), borrador('b', datos({ lineas: [linea] }))], initialState, '2026-12-07', 'usr', ids);
    expect(listas).toHaveLength(1);
    expect(rechazadas[0].problemas.join(' ')).toMatch(/disponible: 5/);
  });

  it('avisa cuando el CAI está por vencer', () => {
    const pe = initialState.puntosEmision[0];
    expect(avisoCai(pe, '2026-12-07')).toBeNull();
    expect(avisoCai(pe, '2027-12-15')).toMatch(/vence/);
    expect(avisoCai(pe, '2028-01-01')).toMatch(/vencido/);
  });
});
