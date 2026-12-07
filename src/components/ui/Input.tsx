import React from 'react';
import Select, { type SelectOption } from './Select';

type InputSize = 'sm' | 'default';

interface BaseProps {
  label?: string;
  error?: string;
  inputSize?: InputSize;
  wrapperClassName?: string;
}

interface InputProps extends BaseProps, React.InputHTMLAttributes<HTMLInputElement> {
  as?: 'input';
}

interface SelectProps extends BaseProps, React.SelectHTMLAttributes<HTMLSelectElement> {
  as: 'select';
  options?: { value: string; label: string }[];
}

interface TextareaProps extends BaseProps, React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  as: 'textarea';
}

type Props = InputProps | SelectProps | TextareaProps;

const baseClass = (size: InputSize = 'default', hasError?: boolean) =>
  [
    'block w-full min-w-0 max-w-full rounded-xl border bg-white dark:bg-slate-700',
    'text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500',
    'focus:outline-none focus:ring-4 focus:ring-blue-500/25 focus:border-blue-500',
    'transition-colors duration-150',
    hasError
      ? 'border-red-500 dark:border-red-400'
      : 'border-slate-200 dark:border-slate-600',
    size === 'sm' ? 'text-sm px-2.5 py-1.5' : 'text-sm px-3.5 py-2.5',
  ].join(' ');

/** Convierte hijos <option> en la lista de opciones del Select personalizado. */
function optionsFromChildren(children: React.ReactNode): SelectOption[] {
  const out: SelectOption[] = [];
  const text = (node: React.ReactNode): string => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(text).join('');
    if (React.isValidElement<{ children?: React.ReactNode }>(node)) return text(node.props.children);
    return '';
  };
  const walk = (nodes: React.ReactNode) => {
    React.Children.forEach(nodes, child => {
      if (!React.isValidElement<{ value?: string | number; disabled?: boolean; children?: React.ReactNode }>(child)) return;
      if (child.type === React.Fragment) { walk(child.props.children); return; }
      if (child.type !== 'option') return;
      const label = text(child.props.children);
      out.push({ value: child.props.value == null ? label : String(child.props.value), label, disabled: child.props.disabled });
    });
  };
  walk(children);
  return out;
}

export default function Input(props: Props) {
  const { label, error, inputSize, wrapperClassName, ...rest } = props;
  const fieldClass = baseClass(inputSize, !!error);

  const field = (() => {
    if (rest.as === 'select') {
      const { options, children, value, onChange, disabled, id, name, className } = rest as SelectProps & { children?: React.ReactNode };
      const opts: SelectOption[] = options ?? optionsFromChildren(children);
      const current = value == null ? '' : String(value);
      return (
        <Select
          value={current}
          onChange={v => onChange?.({ target: { value: v }, currentTarget: { value: v } } as unknown as React.ChangeEvent<HTMLSelectElement>)}
          options={opts}
          label={label}
          disabled={disabled}
          hasError={!!error}
          size={inputSize}
          id={id}
          name={name}
          className={className}
        />
      );
    }
    if (rest.as === 'textarea') {
      const { as: omittedAs, ...taRest } = rest as TextareaProps;
      void omittedAs;
      return <textarea className={fieldClass} rows={3} {...taRest} />;
    }
    const { as: omittedAs, ...inputRest } = rest as InputProps;
    void omittedAs;
    return <input className={fieldClass} {...inputRest} />;
  })();

  if (!label && !error) return field;

  return (
    <div className={['min-w-0', wrapperClassName ?? ''].join(' ')}>
      {label && (
        <label className="block text-sm font-medium text-slate-600 dark:text-slate-300 mb-1.5">
          {label}
        </label>
      )}
      {field}
      {error && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}
