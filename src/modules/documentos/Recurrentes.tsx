import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Plus, ChevronLeft, Pencil, Pause, Play, Square, Trash2, CheckCircle, AlertTriangle, CalendarClock,
  Repeat, FileClock, Inbox, Info, X,
} from 'lucide-react';
import { useStore } from '../../store';
import { useAuth } from '../../auth/AuthContext';
import { useToast } from '../../components/ui/Toast';
import PageHeader from '../../components/ui/PageHeader';
import Table from '../../components/ui/Table';
import type { Column } from '../../components/ui/Table';
import Modal from '../../components/ui/Modal';
import Button from '../../components/ui/Button';
import Input from '../../components/ui/Input';
import Badge from '../../components/ui/Badge';
import StatCard from '../../components/ui/StatCard';
import { ItemSearchInput, PrecioInput } from '../../components/invoice/LineaInputs';
import type {
  BorradorRecurrente, DatosPlantillaRecurrente, EstadoPlantilla, Factura, LineaRecurrente, PlantillaRecurrente,
} from '../../types';
import { fmtMoney, fmtNum } from '../../utils/format';
import {
  avisoCai, calcularPlantilla, fechaCorta, fechaProgramada, hoyHonduras, nombrePeriodo, prepararConfirmaciones,
  primerPeriodoSugerido, problemasEmision, proximaGeneracion, type Confirmacion, type Rechazo,
} from '../../utils/recurring';

const API = '/api/v1/recurring';
const DIAS = Array.from({ length: 31 }, (_, i) => i + 1);
const estadoVariant: Record<EstadoPlantilla, 'success' | 'warning' | 'default'> = { activa: 'success', pausada: 'warning', terminada: 'default' };
const estadoLabel: Record<EstadoPlantilla, string> = { activa: 'Activa', pausada: 'Pausada', terminada: 'Terminada' };

const mayuscula = (texto: string) => texto.charAt(0).toUpperCase() + texto.slice(1);

async function apiError(response: Response, fallback: string): Promise<Error> {
  const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
  return new Error(body?.error?.message ?? fallback);
}

function datosDe(p: PlantillaRecurrente): DatosPlantillaRecurrente {
  return {
    clienteId: p.clienteId, establecimientoId: p.establecimientoId, puntoEmisionId: p.puntoEmisionId, monedaId: p.monedaId,
    formaPagoId: p.formaPagoId, referenciaPago: p.referenciaPago, diaMes: p.diaMes, primerPeriodo: p.primerPeriodo,
    nota: p.nota, lineas: p.lineas,
  };
}

interface Props { onNavigate?: (page: string) => void }

export default function RecurrentesPage({ onNavigate }: Props) {
  const { state, dispatch } = useStore();
  const { sesion, csrfToken } = useAuth();
  const { toast } = useToast();
  const hoy = hoyHonduras();

  const [tab, setTab] = useState<'borradores' | 'plantillas'>('borradores');
  const [plantillas, setPlantillas] = useState<PlantillaRecurrente[]>([]);
  const [borradores, setBorradores] = useState<BorradorRecurrente[]>([]);
  const [cargando, setCargando] = useState(true);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);
  const [editando, setEditando] = useState<PlantillaRecurrente | 'nueva' | null>(null);
  const [confirmar, setConfirmar] = useState<{ listas: Confirmacion[]; rechazadas: Rechazo[] } | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [descartar, setDescartar] = useState<BorradorRecurrente | null>(null);
  const [terminar, setTerminar] = useState<PlantillaRecurrente | null>(null);

  const headers = useMemo(() => ({ 'content-type': 'application/json', ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}) }), [csrfToken]);

  // Cada cambio de `recarga` vuelve a pedir plantillas y borradores al servidor.
  const [recarga, setRecarga] = useState(0);
  const cargar = useCallback(() => setRecarga(n => n + 1), []);

  useEffect(() => {
    if (!sesion) return;
    let activo = true;
    void Promise.all([
      fetch(`${API}/templates`, { credentials: 'include' }),
      fetch(`${API}/drafts`, { credentials: 'include' }),
    ]).then(async ([rp, rb]) => {
      if (!rp.ok) throw await apiError(rp, 'No se pudieron cargar las plantillas.');
      if (!rb.ok) throw await apiError(rb, 'No se pudieron cargar los borradores.');
      const plantillasData = ((await rp.json()) as { data: PlantillaRecurrente[] }).data;
      const borradoresData = ((await rb.json()) as { data: BorradorRecurrente[] }).data;
      if (!activo) return;
      setPlantillas(plantillasData);
      setBorradores(borradoresData);
      setErrorCarga(null);
    }).catch(error => {
      if (activo) setErrorCarga(error instanceof Error ? error.message : 'No se pudo cargar la información.');
    }).finally(() => { if (activo) setCargando(false); });
    return () => { activo = false; };
  }, [sesion, recarga]);

  const nombreCliente = (id: string) => state.clientes.find(c => c.id === id)?.nombre ?? 'Cliente no encontrado';
  const simbolo = (monedaId: string) => state.tiposMoneda.find(m => m.id === monedaId)?.simbolo ?? 'L.';
  const nombreItem = (id: string) => [...state.articulos, ...state.servicios].find(i => i.id === id)?.descripcion ?? 'Ítem no encontrado';

  const activas = plantillas.filter(p => p.estado === 'activa');
  const proxima = activas.map(p => proximaGeneracion(p, hoy)).filter((f): f is string => !!f).sort()[0];

  // Avisos de CAI para los puntos de emisión que usan las plantillas activas y los borradores.
  const idsPuntos = new Set([...activas.map(p => p.puntoEmisionId), ...borradores.map(b => b.plantilla.puntoEmisionId)]);
  const avisos = [...idsPuntos].map(id => avisoCai(state.puntosEmision.find(pe => pe.id === id), hoy)).filter((a): a is string => !!a);

  // ── Acciones ──────────────────────────────────────────────────────────────
  const prepararConfirmacion = (lista: BorradorRecurrente[]) => {
    const preparado = prepararConfirmaciones(lista, state, hoy, state.usuarioActual?.id ?? '');
    if (preparado.listas.length === 0) {
      toast.error(preparado.rechazadas[0]?.problemas[0] ?? 'No hay borradores listos para emitir.');
      return;
    }
    setConfirmar(preparado);
  };

  const emitir = async () => {
    if (!confirmar) return;
    setGuardando(true);
    try {
      const items = confirmar.listas.map(({ borrador, factura }) => ({
        draftId: borrador.id,
        invoice: { numero: factura.numero, clienteId: factura.clienteId, fecha: factura.fecha, total: factura.total.toFixed(2), estado: 'emitido', payload: factura },
      }));
      const response = await fetch(`${API}/drafts/confirm`, { method: 'POST', credentials: 'include', headers, body: JSON.stringify({ items }) });
      if (!response.ok) throw await apiError(response, 'No se pudieron emitir las facturas.');
      const emitidas = ((await response.json()) as { data: Factura[] }).data;
      emitidas.forEach(f => dispatch({ type: 'EMIT_FACTURA', payload: f }));
      toast.success(emitidas.length === 1 ? `Factura ${emitidas[0].numero} emitida.` : `${emitidas.length} facturas emitidas.`);
      setConfirmar(null);
      cargar();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudieron emitir las facturas.');
      cargar();
    } finally {
      setGuardando(false);
    }
  };

  const confirmarDescarte = async () => {
    if (!descartar) return;
    const response = await fetch(`${API}/drafts/${descartar.id}/discard`, { method: 'POST', credentials: 'include', headers: csrfToken ? { 'x-csrf-token': csrfToken } : undefined });
    if (!response.ok) toast.error((await apiError(response, 'No se pudo descartar el borrador.')).message);
    else toast.info('Borrador descartado. No se emitirá factura para ese mes.');
    setDescartar(null);
    cargar();
  };

  const cambiarEstado = async (p: PlantillaRecurrente, estado: EstadoPlantilla) => {
    const response = await fetch(`${API}/templates/${p.id}`, {
      method: 'PATCH', credentials: 'include', headers, body: JSON.stringify({ ...datosDe(p), estado, version: p.version }),
    });
    if (!response.ok) { toast.error((await apiError(response, 'No se pudo actualizar la plantilla.')).message); cargar(); return; }
    toast.success(estado === 'pausada' ? 'Plantilla pausada.' : estado === 'activa' ? 'Plantilla reanudada.' : 'Plantilla terminada.');
    cargar();
  };

  // ── Formulario ────────────────────────────────────────────────────────────
  if (editando) {
    return (
      <PlantillaForm
        plantilla={editando === 'nueva' ? null : editando}
        hoy={hoy}
        onCancel={() => setEditando(null)}
        onSaved={() => { setEditando(null); setTab('plantillas'); cargar(); }}
        headers={headers}
      />
    );
  }

  const accionesPlantilla = (p: PlantillaRecurrente) => p.estado === 'terminada' ? null : (
    <div className="flex gap-1 flex-wrap">
      <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={() => setEditando(p)}>Editar</Button>
      {p.estado === 'activa'
        ? <Button variant="ghost" size="sm" icon={<Pause size={14} />} onClick={() => void cambiarEstado(p, 'pausada')}>Pausar</Button>
        : <Button variant="ghost" size="sm" icon={<Play size={14} />} onClick={() => void cambiarEstado(p, 'activa')}>Reanudar</Button>}
      <Button variant="ghost" size="sm" icon={<Square size={14} />} onClick={() => setTerminar(p)} className="text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-900/20">Terminar</Button>
    </div>
  );

  const columnas: Column<PlantillaRecurrente>[] = [
    {
      key: 'cliente', header: 'Cliente',
      render: p => (
        <div className="min-w-0">
          <p className="font-medium text-slate-900 dark:text-slate-100">{nombreCliente(p.clienteId)}</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 truncate max-w-[16rem]">{p.nota || p.lineas.map(l => nombreItem(l.itemId)).join(', ')}</p>
        </div>
      ),
    },
    { key: 'dia', header: 'Día', className: 'hidden sm:table-cell', render: p => <span className="whitespace-nowrap">Día {p.diaMes}</span> },
    {
      key: 'monto', header: 'Monto mensual',
      render: p => <span className="font-semibold whitespace-nowrap">{fmtMoney(calcularPlantilla(datosDe(p), state).totales.total, simbolo(p.monedaId))}</span>,
    },
    {
      key: 'proxima', header: 'Próximo borrador', className: 'hidden md:table-cell',
      render: p => { const f = proximaGeneracion(p, hoy); return <span className="whitespace-nowrap">{f ? fechaCorta(f) : '—'}</span>; },
    },
    { key: 'estado', header: 'Estado', render: p => <Badge variant={estadoVariant[p.estado]}>{estadoLabel[p.estado]}</Badge> },
    {
      key: 'acciones', header: 'Acciones',
      render: p => accionesPlantilla(p) ?? <span className="text-xs text-slate-400">—</span>,
    },
  ];

  const totalPendiente = borradores.reduce((s, b) => s + calcularPlantilla(b.plantilla, state).totales.total, 0);
  const monedasPendientes = new Set(borradores.map(b => b.plantilla.monedaId));

  return (
    <div className="dark:text-slate-200">
      <PageHeader
        title="Facturas recurrentes"
        subtitle="Plantillas mensuales por cliente. Cada mes se prepara un borrador y tú lo confirmas para emitir la factura."
        action={<Button icon={<Plus size={16} />} onClick={() => setEditando('nueva')}>Nueva plantilla</Button>}
      />

      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4 mb-6">
        <StatCard label="Por confirmar" value={borradores.length} icon={<FileClock size={20} />} tone="amber"
          hint={borradores.length > 0 && monedasPendientes.size === 1 ? fmtMoney(totalPendiente, simbolo([...monedasPendientes][0])) : undefined} />
        <StatCard label="Plantillas activas" value={activas.length} icon={<Repeat size={20} />} tone="blue" />
        <div className="col-span-2 lg:col-span-1">
          <StatCard label="Próximo borrador" value={proxima ? fechaCorta(proxima) : '—'} icon={<CalendarClock size={20} />} tone="green" />
        </div>
      </div>

      {avisos.length > 0 && (
        <div role="alert" className="mb-4 rounded-2xl border border-amber-200 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-900/20 px-4 py-3 text-sm text-amber-800 dark:text-amber-200 flex gap-2">
          <AlertTriangle size={18} className="flex-shrink-0 mt-0.5" />
          <div>{avisos.map(a => <p key={a}>{a} Revisa el punto de emisión antes de confirmar.</p>)}</div>
        </div>
      )}

      {errorCarga && (
        <div role="alert" className="mb-4 rounded-2xl border border-rose-200 bg-rose-50 dark:bg-rose-900/20 dark:border-rose-800/60 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">{errorCarga}</div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-1" role="tablist">
          {([['borradores', `Por confirmar (${borradores.length})`], ['plantillas', `Plantillas (${plantillas.length})`]] as const).map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
              className={['px-3.5 py-1.5 rounded-lg text-sm font-medium transition-colors',
                tab === key ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'].join(' ')}>
              {label}
            </button>
          ))}
        </div>
        {tab === 'borradores' && borradores.length > 1 && (
          <Button icon={<CheckCircle size={16} />} onClick={() => prepararConfirmacion(borradores)}>Confirmar todos</Button>
        )}
      </div>

      {tab === 'borradores' && (
        cargando ? <p className="text-sm text-slate-500 dark:text-slate-400">Cargando…</p>
        : borradores.length === 0 ? (
          <div className="card p-8 text-center">
            <Inbox size={32} className="mx-auto text-slate-300 dark:text-slate-600" />
            <p className="mt-3 font-medium text-slate-700 dark:text-slate-200">No hay facturas por confirmar</p>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              {proxima ? `El próximo borrador se preparará el ${fechaCorta(proxima)}.` : plantillas.length === 0 ? 'Crea una plantilla para tus clientes de cada mes.' : 'No hay plantillas activas.'}
            </p>
            {plantillas.length === 0 && <Button className="mt-4" icon={<Plus size={16} />} onClick={() => setEditando('nueva')}>Nueva plantilla</Button>}
          </div>
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {borradores.map(b => {
              const calc = calcularPlantilla(b.plantilla, state);
              const problemas = problemasEmision(b.plantilla, state, hoy);
              const pe = state.puntosEmision.find(p => p.id === b.plantilla.puntoEmisionId);
              const sym = simbolo(b.plantilla.monedaId);
              return (
                <article key={b.id} className="card p-4 sm:p-5 flex flex-col gap-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">{nombreCliente(b.plantilla.clienteId)}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">{mayuscula(nombrePeriodo(b.periodo))} · programada el {fechaCorta(b.fechaProgramada)}</p>
                    </div>
                    <Badge variant="warning">Borrador</Badge>
                  </div>
                  <ul className="text-sm text-slate-600 dark:text-slate-300 space-y-1">
                    {calc.lineas.map((l, i) => (
                      <li key={i} className="flex justify-between gap-3">
                        <span className="min-w-0">
                          <span>{l.cantidad !== 1 ? `${l.cantidad} × ` : ''}{l.descripcion || 'Ítem no encontrado'}</span>
                          {l.detalle?.trim() && <span className="block text-xs text-slate-400 dark:text-slate-500 whitespace-pre-wrap">{l.detalle.trim()}</span>}
                        </span>
                        <span className="whitespace-nowrap">{fmtNum(l.subtotal)}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="flex items-end justify-between gap-3 border-t border-slate-100 dark:border-slate-700 pt-3">
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      <p>{pe?.nombre ?? 'Punto de emisión no encontrado'}</p>
                      {calc.retencion && <p>Retención {calc.retencion.nombre}</p>}
                    </div>
                    <div className="text-right">
                      <p className="text-xs text-slate-500 dark:text-slate-400">Total</p>
                      <p className="text-lg font-bold text-slate-900 dark:text-slate-100">{fmtMoney(calc.totales.total, sym)}</p>
                    </div>
                  </div>
                  {problemas.length > 0 && (
                    <div className="rounded-xl bg-rose-50 dark:bg-rose-900/20 px-3 py-2 text-xs text-rose-700 dark:text-rose-300 space-y-0.5">
                      {problemas.map(p => <p key={p}>{p}</p>)}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2 justify-end">
                    <Button variant="ghost" size="sm" icon={<Trash2 size={14} />} onClick={() => setDescartar(b)}>Descartar</Button>
                    <Button size="sm" icon={<CheckCircle size={14} />} disabled={problemas.length > 0} onClick={() => prepararConfirmacion([b])}>Confirmar y emitir</Button>
                  </div>
                </article>
              );
            })}
          </div>
        )
      )}

      {tab === 'plantillas' && (
        <>
          <div className="hidden md:block">
            <Table columns={columnas} data={plantillas} emptyMessage={cargando ? 'Cargando…' : 'Aún no hay plantillas. Crea una con “Nueva plantilla”.'} />
          </div>
          {/* En móvil, tarjetas en lugar de tabla */}
          <div className="md:hidden space-y-3">
            {plantillas.length === 0 && <p className="card p-6 text-center text-sm text-slate-500 dark:text-slate-400">{cargando ? 'Cargando…' : 'Aún no hay plantillas.'}</p>}
            {plantillas.map(p => {
              const f = proximaGeneracion(p, hoy);
              return (
                <article key={p.id} className="card p-4 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">{nombreCliente(p.clienteId)}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">{p.nota || p.lineas.map(l => nombreItem(l.itemId)).join(', ')}</p>
                    </div>
                    <Badge variant={estadoVariant[p.estado]}>{estadoLabel[p.estado]}</Badge>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-slate-500 dark:text-slate-400">Día {p.diaMes}{f ? ` · próximo ${fechaCorta(f)}` : ''}</span>
                    <span className="font-semibold">{fmtMoney(calcularPlantilla(datosDe(p), state).totales.total, simbolo(p.monedaId))}</span>
                  </div>
                  {accionesPlantilla(p)}
                </article>
              );
            })}
          </div>
        </>
      )}

      {/* Confirmación de emisión */}
      <Modal open={!!confirmar} onClose={() => !guardando && setConfirmar(null)} title={confirmar && confirmar.listas.length > 1 ? `Emitir ${confirmar.listas.length} facturas` : 'Emitir factura'} size="lg"
        footer={
          <div className="flex gap-2 justify-end">
            <Button variant="secondary" disabled={guardando} onClick={() => setConfirmar(null)}>Cancelar</Button>
            <Button icon={<CheckCircle size={16} />} loading={guardando} onClick={() => void emitir()}>Emitir</Button>
          </div>
        }>
        {confirmar && (
          <div className="space-y-4 text-sm text-slate-700 dark:text-slate-200">
            <p>Se emitirán con fecha <strong>{fechaCorta(hoy)}</strong>, usando el siguiente correlativo y el CAI vigente de cada punto de emisión.</p>
            <ul className="divide-y divide-slate-100 dark:divide-slate-700 rounded-xl border border-slate-200 dark:border-slate-700">
              {confirmar.listas.map(({ borrador, factura }) => (
                <li key={borrador.id} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <p className="font-medium truncate">{nombreCliente(factura.clienteId)}</p>
                    <p className="font-mono text-xs text-slate-500 dark:text-slate-400">{factura.numero}</p>
                  </div>
                  <span className="font-semibold whitespace-nowrap">{fmtMoney(factura.total, simbolo(factura.monedaId))}</span>
                </li>
              ))}
            </ul>
            {confirmar.rechazadas.length > 0 && (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-900/20 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                <p className="font-semibold mb-1">No se incluyen ({confirmar.rechazadas.length}):</p>
                {confirmar.rechazadas.map(r => <p key={r.borrador.id}>{nombreCliente(r.borrador.plantilla.clienteId)}: {r.problemas.join(' ')}</p>)}
              </div>
            )}
            <p className="text-xs text-slate-500 dark:text-slate-400 flex gap-1.5"><Info size={14} className="flex-shrink-0 mt-0.5" />Después podrás verlas, imprimirlas o anularlas en Facturas.</p>
          </div>
        )}
      </Modal>

      {/* Descartar borrador */}
      <Modal open={!!descartar} onClose={() => setDescartar(null)} title="Descartar borrador" size="sm"
        footer={<div className="flex gap-2 justify-end"><Button variant="secondary" onClick={() => setDescartar(null)}>Cancelar</Button><Button variant="danger" onClick={() => void confirmarDescarte()}>Descartar</Button></div>}>
        {descartar && <p className="text-sm text-slate-700 dark:text-slate-200">No se emitirá la factura de <strong>{nombreCliente(descartar.plantilla.clienteId)}</strong> para {nombrePeriodo(descartar.periodo)}. La plantilla sigue activa para los próximos meses.</p>}
      </Modal>

      {/* Terminar plantilla */}
      <Modal open={!!terminar} onClose={() => setTerminar(null)} title="Terminar plantilla" size="sm"
        footer={<div className="flex gap-2 justify-end"><Button variant="secondary" onClick={() => setTerminar(null)}>Cancelar</Button><Button variant="danger" onClick={() => { const p = terminar; setTerminar(null); if (p) void cambiarEstado(p, 'terminada'); }}>Terminar</Button></div>}>
        {terminar && <p className="text-sm text-slate-700 dark:text-slate-200">Ya no se prepararán facturas para <strong>{nombreCliente(terminar.clienteId)}</strong> con esta plantilla, y se descartarán sus borradores pendientes. Esto no se puede deshacer; si solo quieres detenerla un tiempo, usa Pausar.</p>}
      </Modal>

      {onNavigate && borradores.length === 0 && plantillas.length > 0 && (
        <p className="mt-6 text-xs text-slate-500 dark:text-slate-400">
          Las facturas confirmadas aparecen en <button type="button" className="text-blue-600 dark:text-blue-400 hover:underline" onClick={() => onNavigate('facturas')}>Facturas</button>.
        </p>
      )}
    </div>
  );
}

// ── Formulario de plantilla ─────────────────────────────────────────────────
function PlantillaForm({ plantilla, hoy, onCancel, onSaved, headers }: {
  plantilla: PlantillaRecurrente | null; hoy: string; onCancel: () => void; onSaved: () => void; headers: Record<string, string>;
}) {
  const { state } = useStore();
  const { toast } = useToast();
  const [guardando, setGuardando] = useState(false);
  const [form, setForm] = useState<DatosPlantillaRecurrente>(() => plantilla ? datosDe(plantilla) : {
    clienteId: '', establecimientoId: state.establecimientos.find(e => e.activo)?.id ?? '', puntoEmisionId: '',
    monedaId: state.tiposMoneda.find(m => m.activo)?.id ?? '', formaPagoId: state.formasPago.find(f => f.activo)?.id ?? '',
    referenciaPago: '', diaMes: 1, primerPeriodo: primerPeriodoSugerido(1, hoy), nota: '', lineas: [],
  });
  const [mesTocado, setMesTocado] = useState(!!plantilla);
  const [agregando, setAgregando] = useState(false);
  const [linea, setLinea] = useState<LineaRecurrente>({ itemId: '', cantidad: 1, precio: 0, descuento: 0, detalle: '' });

  const set = <K extends keyof DatosPlantillaRecurrente>(key: K, value: DatosPlantillaRecurrente[K]) => setForm(p => ({ ...p, [key]: value }));
  const allItems = [...state.articulos.filter(a => a.activo), ...state.servicios.filter(s => s.activo)];
  const puntos = state.puntosEmision.filter(pe => pe.establecimientoId === form.establecimientoId && pe.activo);
  const pe = state.puntosEmision.find(p => p.id === form.puntoEmisionId);
  const forma = state.formasPago.find(f => f.id === form.formaPagoId);
  const sym = state.tiposMoneda.find(m => m.id === form.monedaId)?.simbolo ?? 'L.';
  const calc = calcularPlantilla(form, state);
  const aviso = avisoCai(pe, hoy);
  const primeraFecha = proximaGeneracion({ estado: 'activa', diaMes: form.diaMes, primerPeriodo: form.primerPeriodo }, hoy);
  const primerMesActual = form.primerPeriodo <= hoy.slice(0, 7) && fechaProgramada(hoy.slice(0, 7), form.diaMes) <= hoy;

  const agregarLinea = () => {
    if (!linea.itemId) { toast.error('Seleccione un producto o servicio'); return; }
    if (!(linea.cantidad > 0)) { toast.error('La cantidad debe ser mayor que cero'); return; }
    set('lineas', [...form.lineas, linea]);
    setLinea({ itemId: '', cantidad: 1, precio: 0, descuento: 0, detalle: '' });
    setAgregando(false);
  };
  const editarLinea = (i: number, cambios: Partial<LineaRecurrente>) => set('lineas', form.lineas.map((l, idx) => idx === i ? { ...l, ...cambios } : l));

  const guardar = async () => {
    if (!form.clienteId) { toast.error('Seleccione un cliente'); return; }
    if (!form.establecimientoId || !form.puntoEmisionId) { toast.error('Seleccione establecimiento y punto de emisión'); return; }
    if (!form.monedaId || !form.formaPagoId) { toast.error('Seleccione moneda y forma de pago'); return; }
    if (forma?.requiereReferencia && !form.referenciaPago.trim()) { toast.error('Ingrese la referencia de pago'); return; }
    if (form.lineas.length === 0) { toast.error('Agregue al menos un producto o servicio'); return; }
    if (form.lineas.some(l => !(l.cantidad > 0) || l.precio < 0 || l.descuento < 0 || l.descuento > 100)) { toast.error('Revise cantidades, precios y descuentos'); return; }
    if (!/^\d{4}-\d{2}$/.test(form.primerPeriodo)) { toast.error('Seleccione el primer mes'); return; }
    setGuardando(true);
    try {
      const body = plantilla ? { ...form, estado: plantilla.estado, version: plantilla.version } : form;
      const response = await fetch(plantilla ? `${API}/templates/${plantilla.id}` : `${API}/templates`, {
        method: plantilla ? 'PATCH' : 'POST', credentials: 'include', headers, body: JSON.stringify(body),
      });
      if (!response.ok) throw await apiError(response, 'No se pudo guardar la plantilla.');
      toast.success(plantilla ? 'Plantilla actualizada.' : 'Plantilla creada.');
      onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo guardar la plantilla.');
    } finally {
      setGuardando(false);
    }
  };

  return (
    <div className="max-w-3xl dark:text-slate-200">
      <PageHeader
        title={plantilla ? 'Editar plantilla' : 'Nueva plantilla recurrente'}
        subtitle={plantilla ? 'Los cambios se aplican desde el próximo borrador. Los borradores ya preparados no cambian.' : 'Se preparará un borrador cada mes con estos datos.'}
        action={<Button variant="secondary" icon={<ChevronLeft size={16} />} onClick={onCancel}>Volver</Button>}
      />
      <div className="card p-5 sm:p-6 space-y-6">
        <section className="space-y-4">
          <h3 className="font-semibold text-slate-800 dark:text-slate-200">Cliente y emisión</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input as="select" label="Cliente" value={form.clienteId} onChange={e => set('clienteId', e.target.value)} wrapperClassName="sm:col-span-2">
              <option value="">— Seleccione —</option>
              {state.clientes.filter(c => c.activo || c.id === form.clienteId).map(c => <option key={c.id} value={c.id}>{c.nombre}{c.rtn ? ` · ${c.rtn}` : ''}</option>)}
            </Input>
            <Input as="select" label="Establecimiento" value={form.establecimientoId} onChange={e => setForm(p => ({ ...p, establecimientoId: e.target.value, puntoEmisionId: '' }))}>
              <option value="">— Seleccione —</option>
              {state.establecimientos.filter(e => e.activo).map(e => <option key={e.id} value={e.id}>{e.nombre}</option>)}
            </Input>
            <Input as="select" label="Punto de emisión" value={form.puntoEmisionId} onChange={e => set('puntoEmisionId', e.target.value)}>
              <option value="">— Seleccione —</option>
              {puntos.map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}
            </Input>
            {aviso && <p className="sm:col-span-2 -mt-2 text-xs text-amber-600 dark:text-amber-400 flex items-center gap-1"><AlertTriangle size={12} /> {aviso}</p>}
            <Input as="select" label="Moneda" value={form.monedaId} onChange={e => set('monedaId', e.target.value)}
              options={state.tiposMoneda.filter(m => m.activo || m.id === form.monedaId).map(m => ({ value: m.id, label: `${m.nombre} (${m.codigoIso})` }))} />
            <Input as="select" label="Forma de pago" value={form.formaPagoId} onChange={e => setForm(p => ({ ...p, formaPagoId: e.target.value, referenciaPago: '' }))}
              options={state.formasPago.filter(f => f.activo || f.id === form.formaPagoId).map(f => ({ value: f.id, label: f.nombre }))} />
            {forma?.requiereReferencia && (
              <Input as="input" label="Referencia de pago" value={form.referenciaPago} maxLength={200} wrapperClassName="sm:col-span-2"
                onChange={e => set('referenciaPago', e.target.value)} placeholder="N° de cuenta, transferencia, etc." />
            )}
          </div>
        </section>

        <section className="space-y-4">
          <h3 className="font-semibold text-slate-800 dark:text-slate-200">Programación</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input as="select" label="Día del mes" value={String(form.diaMes)}
              onChange={e => { const dia = Number(e.target.value); setForm(p => ({ ...p, diaMes: dia, primerPeriodo: mesTocado ? p.primerPeriodo : primerPeriodoSugerido(dia, hoy) })); }}
              options={DIAS.map(d => ({ value: String(d), label: `Día ${d}` }))} />
            <Input as="input" type="month" label="Primer mes a facturar" value={form.primerPeriodo}
              onChange={e => { setMesTocado(true); set('primerPeriodo', e.target.value); }} />
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 flex gap-1.5">
            <Info size={14} className="flex-shrink-0 mt-0.5" />
            <span>
              {primerMesActual
                ? 'El borrador de este mes se preparará en cuanto guardes. '
                : primeraFecha ? `El primer borrador se preparará el ${fechaCorta(primeraFecha)}. ` : ''}
              {form.diaMes > 28 && 'En meses con menos días se usa el último día del mes. '}
              El correlativo y el CAI se asignan solo cuando confirmas.
            </span>
          </p>
        </section>

        <section className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h3 className="font-semibold text-slate-800 dark:text-slate-200">Productos y servicios</h3>
            {!agregando && <Button size="sm" icon={<Plus size={14} />} onClick={() => setAgregando(true)}>Agregar ítem</Button>}
          </div>
          {agregando && (
            <div className="p-4 bg-blue-50 dark:bg-blue-900/10 rounded-xl border border-blue-200 dark:border-blue-800 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <ItemSearchInput allItems={allItems} articulos={state.articulos.filter(a => a.activo)} value={linea.itemId}
                  onChange={(id, precio) => setLinea(p => ({ ...p, itemId: id, precio }))} />
                <Input as="input" type="number" label="Cantidad" value={linea.cantidad} min={1}
                  onChange={e => setLinea(p => ({ ...p, cantidad: Number(e.target.value) }))} />
                <PrecioInput sym={sym} value={linea.precio} onChange={v => setLinea(p => ({ ...p, precio: v }))} />
                <Input as="input" type="number" label="Descuento (%)" value={linea.descuento} min={0} max={100}
                  onChange={e => setLinea(p => ({ ...p, descuento: Number(e.target.value) }))} />
                <Input as="textarea" label="Descripción adicional" rows={2} maxLength={1000} wrapperClassName="sm:col-span-2"
                  placeholder="Por ejemplo: Servicio correspondiente al mes (opcional)" value={linea.detalle}
                  onChange={e => setLinea(p => ({ ...p, detalle: e.target.value }))} />
              </div>
              <div className="flex gap-2">
                <Button size="sm" onClick={agregarLinea}>Agregar</Button>
                <Button size="sm" variant="secondary" onClick={() => setAgregando(false)}>Cancelar</Button>
              </div>
            </div>
          )}
          {form.lineas.length === 0 ? (
            !agregando && <p className="text-sm text-slate-400 dark:text-slate-500 py-4 text-center">Agregue los productos o servicios que se facturan cada mes.</p>
          ) : (
            <div className="space-y-2">
              {form.lineas.map((l, i) => {
                const calculada = calc.lineas[i];
                return (
                  <div key={i} className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{calculada?.descripcion || 'Ítem no encontrado'}</p>
                      <button type="button" aria-label="Quitar ítem" onClick={() => set('lineas', form.lineas.filter((_, idx) => idx !== i))} className="text-rose-400 hover:text-rose-600 p-1"><X size={16} /></button>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <Input as="input" type="number" label="Cantidad" inputSize="sm" min={1} value={l.cantidad} onChange={e => editarLinea(i, { cantidad: Number(e.target.value) })} />
                      <Input as="input" type="number" label={`Precio (${sym})`} inputSize="sm" min={0} step="0.01" value={l.precio} onChange={e => editarLinea(i, { precio: Number(e.target.value) })} />
                      <Input as="input" type="number" label="Desc. (%)" inputSize="sm" min={0} max={100} value={l.descuento} onChange={e => editarLinea(i, { descuento: Number(e.target.value) })} />
                    </div>
                    <Input as="textarea" rows={1} maxLength={1000} placeholder="Descripción adicional (opcional)" aria-label="Descripción adicional"
                      value={l.detalle} onChange={e => editarLinea(i, { detalle: e.target.value })} />
                    {calculada && (
                      <p className="text-xs text-right text-slate-500 dark:text-slate-400">
                        {calculada.tipoImpuestoPorcentaje > 0 ? `ISV ${calculada.tipoImpuestoPorcentaje}% · ` : 'Exento · '}Total {fmtMoney(calculada.total, sym)}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {form.lineas.length > 0 && (
            <div className="bg-slate-50 dark:bg-slate-700/30 rounded-xl p-4 space-y-1.5 text-sm">
              <div className="flex justify-between text-slate-600 dark:text-slate-400"><span>Subtotal</span><span>{fmtMoney(calc.totales.subtotal, sym)}</span></div>
              {calc.totales.impuestos.map(imp => (
                <div key={imp.tipoId} className="flex justify-between text-slate-600 dark:text-slate-400"><span>ISV {imp.porcentaje}%</span><span>{fmtMoney(imp.monto, sym)}</span></div>
              ))}
              {calc.totales.retencionMonto > 0 && (
                <div className="flex justify-between text-orange-600 dark:text-orange-400"><span>Retención ({calc.retencion?.nombre})</span><span>- {fmtMoney(calc.totales.retencionMonto, sym)}</span></div>
              )}
              <div className="flex justify-between text-base font-bold text-slate-900 dark:text-slate-100 pt-2 border-t border-slate-200 dark:border-slate-600">
                <span>Total mensual</span><span className="text-blue-600 dark:text-blue-400">{fmtMoney(calc.totales.total, sym)}</span>
              </div>
            </div>
          )}
        </section>

        <section>
          <Input as="textarea" label="Nota interna (opcional)" rows={2} maxLength={500} value={form.nota}
            placeholder="Por ejemplo: Contrato de soporte 2027. No aparece en la factura."
            onChange={e => set('nota', e.target.value)} />
        </section>

        <div className="flex justify-end gap-2 pt-4 border-t border-slate-100 dark:border-slate-700">
          <Button variant="secondary" onClick={onCancel}>Cancelar</Button>
          <Button icon={<CheckCircle size={16} />} loading={guardando} onClick={() => void guardar()}>{plantilla ? 'Guardar cambios' : 'Crear plantilla'}</Button>
        </div>
      </div>
    </div>
  );
}
