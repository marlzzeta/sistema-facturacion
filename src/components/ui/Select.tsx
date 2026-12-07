import React from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search, X } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  /** Nombre del campo; se usa como título de la hoja en móvil y para lectores de pantalla. */
  label?: string;
  /** Texto cuando el valor no coincide con ninguna opción. */
  placeholder?: string;
  /** Muestra la caja de búsqueda. Por defecto, solo si hay más de 7 opciones. */
  searchable?: boolean;
  disabled?: boolean;
  hasError?: boolean;
  size?: 'sm' | 'default';
  id?: string;
  name?: string;
  className?: string;
}

const normalize = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const PANEL_GAP = 6;
const PANEL_MAX_H = 320;

/**
 * Lista desplegable con el mismo diseño que los filtros de Facturas:
 * panel blanco redondeado con sombra, filas con relleno y la opción elegida
 * resaltada en azul con un check. En móvil se abre como hoja inferior.
 */
export default function Select({
  value, onChange, options, label, placeholder = '— Seleccione —', searchable,
  disabled, hasError, size = 'default', id, name, className,
}: SelectProps) {
  const reactId = React.useId();
  const baseId = id ?? `sel-${reactId.replace(/:/g, '')}`;
  const listId = `${baseId}-list`;

  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [active, setActive] = React.useState(-1);
  const [mobile, setMobile] = React.useState(false);
  const [pos, setPos] = React.useState<{ top?: number; bottom?: number; left: number; width: number; maxHeight: number } | null>(null);

  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  const searchRef = React.useRef<HTMLInputElement>(null);
  const typeahead = React.useRef<{ text: string; at: number }>({ text: '', at: 0 });

  const showSearch = searchable ?? options.length > 7;
  const selected = options.find(o => o.value === value);

  const filtered = React.useMemo(() => {
    if (!showSearch || !query.trim()) return options;
    const q = normalize(query.trim());
    return options.filter(o => normalize(o.label).includes(q));
  }, [options, query, showSearch]);

  const place = React.useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const width = Math.min(Math.max(r.width, 224), vw - 16);
    const left = Math.max(8, Math.min(r.left, vw - width - 8));
    const below = vh - r.bottom - PANEL_GAP - 8;
    const above = r.top - PANEL_GAP - 8;
    if (below >= Math.min(PANEL_MAX_H, 200) || below >= above) {
      setPos({ top: r.bottom + PANEL_GAP, left, width, maxHeight: Math.min(PANEL_MAX_H, below) });
    } else {
      setPos({ bottom: vh - r.top + PANEL_GAP, left, width, maxHeight: Math.min(PANEL_MAX_H, above) });
    }
  }, []);

  const openMenu = React.useCallback(() => {
    if (disabled) return;
    setMobile(window.matchMedia('(max-width: 639px)').matches);
    setQuery('');
    const idx = options.findIndex(o => o.value === value && !o.disabled);
    setActive(idx >= 0 ? idx : options.findIndex(o => !o.disabled));
    place();
    setOpen(true);
  }, [disabled, options, value, place]);

  const closeMenu = React.useCallback((focusTrigger = true) => {
    setOpen(false);
    if (focusTrigger) triggerRef.current?.focus();
  }, []);

  const choose = (opt: SelectOption) => {
    if (opt.disabled) return;
    if (opt.value !== value) onChange(opt.value);
    closeMenu();
  };

  // Foco inicial al abrir
  React.useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
      if (showSearch && !mobile) searchRef.current?.focus();
      else listRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(t);
  }, [open, showSearch, mobile]);

  // Cerrar al hacer clic fuera; Escape sin cerrar el modal que lo contiene
  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        closeMenu();
      }
    };
    const onMove = () => { if (!mobile) place(); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [open, mobile, place, closeMenu]);

  // Mantener visible la opción activa
  React.useEffect(() => {
    if (!open || active < 0) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const move = (dir: 1 | -1) => {
    if (filtered.length === 0) return;
    let i = active;
    for (let n = 0; n < filtered.length; n++) {
      i = (i + dir + filtered.length) % filtered.length;
      if (!filtered[i].disabled) { setActive(i); return; }
    }
  };

  const onListKey = (e: React.KeyboardEvent) => {
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); move(1); break;
      case 'ArrowUp': e.preventDefault(); move(-1); break;
      case 'Home': e.preventDefault(); setActive(filtered.findIndex(o => !o.disabled)); break;
      case 'End': {
        e.preventDefault();
        for (let i = filtered.length - 1; i >= 0; i--) if (!filtered[i].disabled) { setActive(i); break; }
        break;
      }
      case 'Enter':
        e.preventDefault();
        if (active >= 0 && filtered[active]) choose(filtered[active]);
        break;
      case ' ':
        if (e.target === searchRef.current) break;
        e.preventDefault();
        if (active >= 0 && filtered[active]) choose(filtered[active]);
        break;
      case 'Tab':
        closeMenu(false);
        break;
      default:
        if (e.target !== searchRef.current && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const now = Date.now();
          const ta = typeahead.current;
          ta.text = now - ta.at > 700 ? e.key : ta.text + e.key;
          ta.at = now;
          const q = normalize(ta.text);
          const idx = filtered.findIndex(o => !o.disabled && normalize(o.label).startsWith(q));
          if (idx >= 0) setActive(idx);
        }
    }
  };

  const onTriggerKey = (e: React.KeyboardEvent) => {
    if (open) return;
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
      e.preventDefault();
      openMenu();
    }
  };

  const triggerClass = [
    'flex w-full min-w-0 max-w-full items-center justify-between gap-2 rounded-xl border text-left',
    'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100',
    'focus:outline-none focus:ring-4 focus:ring-blue-500/25 focus:border-blue-500',
    'transition-colors duration-150',
    hasError ? 'border-red-500 dark:border-red-400' : 'border-slate-200 dark:border-slate-600',
    open ? 'ring-4 ring-blue-500/25 border-blue-500 dark:border-blue-500' : '',
    disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:border-slate-300 dark:hover:border-slate-500',
    size === 'sm' ? 'text-sm px-2.5 py-1.5' : 'text-sm px-3.5 py-2.5',
    className ?? '',
  ].join(' ');

  const activeId = active >= 0 && filtered[active] ? `${baseId}-opt-${active}` : undefined;

  const panel = open && (
    <>
      {mobile && (
        <div className="fixed inset-0 z-[70] bg-slate-900/30" onClick={() => closeMenu()} />
      )}
      <div
        ref={panelRef}
        className={[
          'z-[70] flex flex-col bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-xl text-slate-700 dark:text-slate-200',
          mobile
            ? 'fixed inset-x-0 bottom-0 max-h-[75vh] rounded-t-2xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))]'
            : 'fixed rounded-2xl p-2',
        ].join(' ')}
        style={!mobile && pos ? {
          top: pos.top, bottom: pos.bottom, left: pos.left, width: pos.width, maxHeight: pos.maxHeight,
        } : undefined}
        onKeyDown={onListKey}
      >
        {mobile && (
          <div className="mb-3 flex items-center justify-between">
            <p className="text-base font-semibold text-slate-900 dark:text-slate-100">{label ?? 'Seleccione'}</p>
            <button type="button" onClick={() => closeMenu()} aria-label="Cerrar" className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700">
              <X size={18} />
            </button>
          </div>
        )}
        {showSearch && (
          <div className="relative mb-2 shrink-0">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={e => {
                const q = e.target.value;
                setQuery(q);
                const nq = normalize(q.trim());
                setActive(options.filter(o => !nq || normalize(o.label).includes(nq)).findIndex(o => !o.disabled));
              }}
              placeholder="Buscar..."
              aria-label={label ? `Buscar ${label.toLowerCase()}` : 'Buscar'}
              aria-controls={listId}
              aria-activedescendant={activeId}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-700 py-2 pl-9 pr-3 text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </div>
        )}
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          tabIndex={-1}
          aria-label={label}
          aria-activedescendant={showSearch && !mobile ? undefined : activeId}
          className="min-h-0 flex-1 overflow-y-auto outline-none"
        >
          {filtered.length === 0 && (
            <p className="px-3 py-3 text-sm text-slate-400 dark:text-slate-500">Sin resultados</p>
          )}
          {filtered.map((o, i) => {
            const isSel = o.value === value;
            const isActive = i === active;
            return (
              <div
                key={`${o.value}-${i}`}
                id={`${baseId}-opt-${i}`}
                data-index={i}
                role="option"
                aria-selected={isSel}
                aria-disabled={o.disabled || undefined}
                onMouseEnter={() => !o.disabled && setActive(i)}
                onMouseDown={e => e.preventDefault()}
                onClick={() => choose(o)}
                className={[
                  'flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 sm:py-2 text-left text-sm transition-colors',
                  o.disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
                  isSel
                    ? 'bg-blue-50 font-semibold text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                    : isActive
                      ? 'bg-slate-100 text-slate-900 dark:bg-slate-700/70 dark:text-slate-100'
                      : 'text-slate-700 dark:text-slate-200',
                ].join(' ')}
              >
                <span className="min-w-0 break-words">{o.label}</span>
                {isSel && <Check size={16} className="shrink-0 text-blue-600 dark:text-blue-300" />}
              </div>
            );
          })}
        </div>
      </div>
    </>
  );

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        id={baseId}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={label ? `${label}: ${selected?.label ?? placeholder}` : undefined}
        onClick={() => (open ? closeMenu() : openMenu())}
        onKeyDown={onTriggerKey}
        className={triggerClass}
      >
        <span className={['min-w-0 truncate', selected ? '' : 'text-slate-400 dark:text-slate-400'].join(' ')}>
          {selected?.label ?? placeholder}
        </span>
        <ChevronDown size={16} className={`shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {name && <input type="hidden" name={name} value={value} />}
      {panel && createPortal(panel, document.body)}
    </>
  );
}
