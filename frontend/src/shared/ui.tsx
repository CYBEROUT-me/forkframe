/** Small pieces shared by every page. */
import { useEffect, useRef, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { documentIcon, icons } from '../graph/catalog';
import type { NodeType } from '../graph/types';

export function Logo({ size = 31 }: { size?: number }) {
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" style={{ fill: 'var(--ink)' }} />
      <path d="M6 16H11C17 16 14 8 21 8H26M11 16C17 16 14 24 21 24H26" fill="none" style={{ stroke: 'var(--ink-text)' }} strokeWidth="2.6" strokeLinecap="round" />
      <circle cx="26" cy="8" r="2.6" style={{ fill: 'var(--accent)' }} />
    </svg>
  );
}

export function Icon({ type, path }: { type?: NodeType; path?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path ?? (type && icons[type]) ?? documentIcon} />
    </svg>
  );
}

/**
 * Call `handler` on the native change event: when a text field loses focus or Enter is pressed,
 * a slider is released, an option is chosen. React's onChange fires on every keystroke instead.
 */
function useCommit<E extends HTMLInputElement | HTMLSelectElement>(handler: (el: E) => void, value: string, revision: unknown) {
  const ref = useRef<E>(null);
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const el = ref.current!;
    const listener = () => latest.current(el);
    el.addEventListener('change', listener);
    return () => el.removeEventListener('change', listener);
  }, []);
  useEffect(() => {
    const el = ref.current!;
    if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = value === 'true';
    else el.value = value;
  }, [value, revision]);
  return ref;
}

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'defaultValue'> & {
  value: string | number | boolean;
  revision?: unknown;
  onCommit: (el: HTMLInputElement) => void;
};

export function Input({ value, revision, onCommit, ...rest }: InputProps) {
  const ref = useCommit<HTMLInputElement>(onCommit, String(value), revision);
  return <input ref={ref} {...rest} />;
}

type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange' | 'defaultValue'> & {
  value: string | number;
  revision?: unknown;
  onCommit: (el: HTMLSelectElement) => void;
  options: [string, string][];
};

export function Select({ value, revision, onCommit, options, ...rest }: SelectProps) {
  const ref = useCommit<HTMLSelectElement>(onCommit, String(value), revision);
  return (
    <select ref={ref} {...rest}>
      {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
    </select>
  );
}

export function Field({ label, children, id, title }: { label: ReactNode; children: ReactNode; id?: string; title?: string }) {
  return <label id={id} title={title}>{label}{children}</label>;
}
