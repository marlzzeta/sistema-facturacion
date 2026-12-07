import React from 'react';
import { Search, X } from 'lucide-react';
import { fmtNum } from '../../utils/format';

// ── ItemSearchInput: searchable combobox for articles and services ────────────
export function ItemSearchInput({
  allItems, articulos, value, onChange,
}: {
  allItems: { id: string; codigo: string; descripcion: string; precio: number; tipo: string }[];
  articulos: { id: string; codigo: string; descripcion: string; stock: number }[];
  value: string;
  onChange: (id: string, precio: number) => void;
}) {
  const [query, setQuery] = React.useState('');
  const [open, setOpen] = React.useState(false);
  const wrapRef = React.useRef<HTMLDivElement>(null);

  const selected = allItems.find(i => i.id === value);

  const filtered = query.trim() === ''
    ? allItems
    : allItems.filter(i =>
        `${i.codigo} ${i.descripcion}`.toLowerCase().includes(query.toLowerCase())
      );

  const arts = filtered.filter(i => i.tipo === 'articulo');
  const srvs = filtered.filter(i => i.tipo === 'servicio');

  React.useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const select = (id: string) => {
    const item = allItems.find(i => i.id === id);
    if (item) { onChange(id, item.precio); setQuery(''); setOpen(false); }
  };

  const getStock = (id: string) => articulos.find(a => a.id === id)?.stock;

  return (
    <div className="sm:col-span-2 flex flex-col gap-1" ref={wrapRef}>
      <label className="text-sm font-medium text-gray-700 dark:text-slate-300">Artículo / Servicio</label>
      <div className="relative">
        <div
          className="flex items-center gap-2 w-full rounded-lg border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-700 px-3 py-2 text-sm cursor-text focus-within:ring-2 focus-within:ring-blue-500"
          onClick={() => { setOpen(true); }}
        >
          <Search size={14} className="text-gray-400 shrink-0" />
          <input
            type="text"
            placeholder={selected ? `[${selected.codigo}] ${selected.descripcion}` : 'Buscar por código o nombre…'}
            value={open ? query : (selected ? `[${selected.codigo}] ${selected.descripcion}` : '')}
            onChange={e => { setQuery(e.target.value); setOpen(true); }}
            onFocus={() => { setOpen(true); setQuery(''); }}
            className="flex-1 bg-transparent outline-none text-gray-900 dark:text-slate-100 placeholder:text-gray-400 dark:placeholder:text-slate-500"
          />
          {selected && (
            <button onClick={e => { e.stopPropagation(); onChange('', 0); setQuery(''); }} className="text-gray-400 hover:text-red-500">
              <X size={14} />
            </button>
          )}
        </div>

        {open && (
          <div className="absolute z-50 mt-1 w-full bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-600 rounded-lg shadow-lg max-h-64 overflow-y-auto">
            {arts.length === 0 && srvs.length === 0 && (
              <p className="px-4 py-3 text-sm text-gray-400">Sin resultados para "{query}"</p>
            )}
            {arts.length > 0 && (
              <>
                <div className="px-3 py-1.5 text-xs font-semibold text-gray-500 dark:text-slate-400 bg-gray-50 dark:bg-slate-700/50 sticky top-0">ARTÍCULOS</div>
                {arts.map(a => {
                  const stock = getStock(a.id);
                  return (
                    <button key={a.id} onMouseDown={() => select(a.id)}
                      className={`w-full text-left px-4 py-2 text-sm hover:bg-blue-50 dark:hover:bg-blue-900/20 flex justify-between items-center gap-2 ${value === a.id ? 'bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300' : 'text-gray-900 dark:text-slate-100'}`}>
                      <span><span className="font-mono text-xs text-gray-400 mr-2">{a.codigo}</span>{a.descripcion}</span>
                      {stock !== undefined && <span className={`text-xs px-1.5 py-0.5 rounded-full font-medium ${stock > 0 ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>Stock: {stock}</span>}
                    </button>
                  );
                })}
              </>
            )}
            {srvs.length > 0 && (
              <>
                <div className="px-3 py-1.5 text-xs font-semibold text-gray-500 dark:text-slate-400 bg-gray-50 dark:bg-slate-700/50 sticky top-0">SERVICIOS</div>
                {srvs.map(s => (
                  <button key={s.id} onMouseDown={() => select(s.id)}
                    className={`w-full text-left px-4 py-2 text-sm hover:bg-blue-50 dark:hover:bg-blue-900/20 flex items-center gap-2 ${value === s.id ? 'bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300' : 'text-gray-900 dark:text-slate-100'}`}>
                    <span className="font-mono text-xs text-gray-400">{s.codigo}</span>{s.descripcion}
                  </button>
                ))}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ── PrecioInput: text input that shows formatted number, edits as plain number ─
export function PrecioInput({ sym, value, onChange }: { sym: string; value: number; onChange: (v: number) => void }) {
  const [display, setDisplay] = React.useState(fmtNum(value));
  const [focused, setFocused] = React.useState(false);

  return (
    <div className="flex flex-col gap-1">
      <label className="text-sm font-medium text-gray-700 dark:text-slate-300">Precio ({sym})</label>
      <input
        type="text"
        inputMode="decimal"
        value={focused ? display : fmtNum(value)}
        onFocus={() => { setFocused(true); setDisplay(value === 0 ? '' : String(value)); }}
        onChange={e => {
          const raw = e.target.value.replace(/[^0-9.]/g, '');
          setDisplay(raw);
          const num = parseFloat(raw);
          if (!isNaN(num)) onChange(num);
        }}
        onBlur={() => {
          setFocused(false);
          const num = parseFloat(display.replace(/,/g, ''));
          if (!isNaN(num)) { onChange(num); setDisplay(fmtNum(num)); }
          else { onChange(0); setDisplay(fmtNum(0)); }
        }}
        className="w-full rounded-lg border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-slate-100 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
      />
    </div>
  );
}

