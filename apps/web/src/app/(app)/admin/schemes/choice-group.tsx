'use client';
// Owner: 3a track A. A required radio choice with plain-English help per option. Nothing is preselected unless `value` is set.

export interface ChoiceOption<T extends string> {
  value: T;
  label: string;
  help: string;
}

export function ChoiceGroup<T extends string>({
  name, legend, hint, options, value, onChange, error,
}: {
  name: string;
  legend: string;
  hint?: string;
  options: readonly ChoiceOption<T>[];
  value: '' | T;
  onChange: (v: T) => void;
  error?: string;
}) {
  const base = `cg-${name}`;
  const describedBy = [hint && `${base}-hint`, error && `${base}-error`].filter(Boolean).join(' ') || undefined;
  return (
    <fieldset className="space-y-2" aria-describedby={describedBy} data-field={name}>
      <legend className="text-sm font-medium text-ink">{legend}</legend>
      {hint && <p id={`${base}-hint`} className="text-xs text-muted">{hint}</p>}
      <div className="grid gap-2">
        {options.map((o) => {
          const id = `${base}-${o.value}`;
          return (
            <div
              key={o.value}
              className={`flex items-start gap-3 rounded-lg border px-3 py-2 ${value === o.value ? 'border-accent bg-accent/5' : 'border-line bg-surface'} ${error ? 'border-danger' : ''}`}
            >
              <input
                id={id} type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)}
                aria-describedby={`${id}-help`} aria-invalid={!!error}
                className="mt-3.5 h-4 w-4 shrink-0 accent-accent"
              />
              <div className="min-w-0">
                <label htmlFor={id} className="flex min-h-11 cursor-pointer items-center text-sm font-medium text-ink">{o.label}</label>
                <p id={`${id}-help`} className="-mt-1.5 pb-1 text-xs text-muted">{o.help}</p>
              </div>
            </div>
          );
        })}
      </div>
      {error && <p id={`${base}-error`} role="alert" className="text-xs text-danger">{error}</p>}
    </fieldset>
  );
}
