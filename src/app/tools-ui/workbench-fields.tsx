import type { ReactNode } from 'react';
import { TABLES } from '@/data/schema';
import {
  DOC_KIND_OPTIONS,
  LEVEL_OPTIONS,
  MAX_WHERE,
  SERIES_OPTIONS,
  SERVICE_OPTIONS,
  TABLE_OPTIONS,
  WHERE_OPS,
  columnsFor,
  withTable,
  type ChangesForm,
  type DocsForm,
  type FieldErrors,
  type LogContextForm,
  type MetricForm,
  type RowsForm,
  type SearchLogsForm,
  type WhereOp,
} from './workbench-model';
import styles from './tools-ui.module.css';
import wb from './workbench.module.css';

/** Id of a control, for labels, error text and "focus the first invalid field". */
export const fieldId = (tool: string, key: string): string => `wb-${tool}-${key.replace(/[^a-z0-9]+/gi, '-')}`;

interface FieldProps {
  tool: string;
  name: string;
  label: string;
  error: string | undefined;
  hint?: string;
  children: (props: { id: string; 'aria-invalid': true | undefined; 'aria-describedby': string | undefined }) => ReactNode;
}

function Field({ tool, name, label, error, hint, children }: FieldProps): ReactNode {
  const id = fieldId(tool, name);
  const describedBy = [error ? `${id}-err` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className={styles.field}>
      <label className={styles.label} htmlFor={id}>
        {label}
      </label>
      {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy })}
      {hint ? (
        <p className={styles.hint} id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p className={styles.error} id={`${id}-err`}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

interface FormProps<T> {
  form: T;
  errors: FieldErrors;
  onChange: (next: T) => void;
}

/** A text input bound to one string key of the form. */
function TextField<T extends object, K extends keyof T>({
  tool,
  form,
  name,
  label,
  errors,
  onChange,
  hint,
  mono,
  placeholder,
}: FormProps<T> & { tool: string; name: K & string; label: string; hint?: string; mono?: boolean; placeholder?: string }): ReactNode {
  return (
    <Field tool={tool} name={name} label={label} error={errors[name]} {...(hint ? { hint } : {})}>
      {(p) => (
        <input
          {...p}
          className={`${styles.input} ${mono ? styles.mono : ''}`}
          type="text"
          value={String(form[name])}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => onChange({ ...form, [name]: e.target.value })}
        />
      )}
    </Field>
  );
}

function SelectField<T extends object>({
  tool,
  form,
  name,
  label,
  errors,
  onChange,
  options,
  anyLabel,
}: FormProps<T> & { tool: string; name: keyof T & string; label: string; options: readonly string[]; anyLabel?: string }): ReactNode {
  return (
    <Field tool={tool} name={name} label={label} error={errors[name]}>
      {(p) => (
        <select {...p} className={styles.select} value={String(form[name])} onChange={(e) => onChange({ ...form, [name]: e.target.value })}>
          {anyLabel !== undefined ? <option value="">{anyLabel}</option> : null}
          {options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

const TIME_HINT = 'UTC, like 2026-03-14T06:10:00Z';

export function RowsFields({ form, errors, onChange }: FormProps<RowsForm>): ReactNode {
  const tool = 'query_rows';
  const allowed = columnsFor(form.table);
  const setWhere = (i: number, patch: Partial<RowsForm['where'][number]>) =>
    onChange({ ...form, where: form.where.map((w, j) => (j === i ? { ...w, ...patch } : w)) });
  const colListId = `wb-${tool}-cols`;
  return (
    <>
      <Field tool={tool} name="table" label="Table" error={errors.table}>
        {(p) => (
          <select {...p} className={styles.select} value={form.table} onChange={(e) => onChange(withTable(form, e.target.value as RowsForm['table']))}>
            {TABLE_OPTIONS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        )}
      </Field>

      <fieldset className={wb.group} aria-describedby={errors.columns ? `${fieldId(tool, 'columns')}-err` : undefined}>
        <legend className={styles.label}>Columns</legend>
        <div className={wb.checks} id={fieldId(tool, 'columns')} tabIndex={-1}>
          {allowed.map((c) => (
            <label key={c} className={wb.check}>
              <input
                type="checkbox"
                checked={form.columns.includes(c)}
                onChange={(e) =>
                  onChange({ ...form, columns: e.target.checked ? allowed.filter((a) => form.columns.includes(a) || a === c) : form.columns.filter((x) => x !== c) })
                }
              />
              <span className={styles.mono}>{c}</span>
            </label>
          ))}
        </div>
        <p className={styles.hint}>
          Columns that never leave the store ({TABLES[form.table].denied.length > 0 ? TABLES[form.table].denied.join(', ') : 'none for this table'}) are not offered.
        </p>
        {errors.columns ? (
          <p className={styles.error} id={`${fieldId(tool, 'columns')}-err`}>
            {errors.columns}
          </p>
        ) : null}
      </fieldset>

      <datalist id={colListId}>
        {allowed.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>

      <fieldset className={wb.group}>
        <legend className={styles.label}>Filters (up to {MAX_WHERE})</legend>
        {form.where.map((w, i) => (
          <div key={i} className={wb.where}>
            <Field tool={tool} name={`where[${i}].column`} label={`Filter ${i + 1} column`} error={errors[`where[${i}].column`]}>
              {(p) => <input {...p} className={`${styles.input} ${styles.mono}`} list={colListId} value={w.column} autoComplete="off" spellCheck={false} onChange={(e) => setWhere(i, { column: e.target.value })} />}
            </Field>
            <Field tool={tool} name={`where[${i}].op`} label="Operator" error={errors[`where[${i}].op`]}>
              {(p) => (
                <select {...p} className={styles.select} value={w.op} onChange={(e) => setWhere(i, { op: e.target.value as WhereOp })}>
                  {WHERE_OPS.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field tool={tool} name={`where[${i}].value`} label="Value" error={errors[`where[${i}].value`]}>
              {(p) => (
                <input
                  {...p}
                  className={`${styles.input} ${styles.mono}`}
                  value={w.value}
                  disabled={w.op === 'is_null' || w.op === 'not_null'}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setWhere(i, { value: e.target.value })}
                />
              )}
            </Field>
            <button type="button" className={styles.btn} aria-label={`Remove filter ${i + 1}`} onClick={() => onChange({ ...form, where: form.where.filter((_, j) => j !== i) })}>
              Remove
            </button>
          </div>
        ))}
        <div>
          <button
            type="button"
            className={styles.btn}
            disabled={form.where.length >= MAX_WHERE}
            onClick={() => onChange({ ...form, where: [...form.where, { column: '', op: '=', value: '' }] })}
          >
            Add a filter
          </button>
        </div>
      </fieldset>

      <fieldset className={wb.group}>
        <legend className={styles.label}>Result</legend>
        <div className={wb.checks}>
          {(
            [
              ['rows', 'Show rows'],
              ['count', 'Count rows'],
              ['group', 'Count by column'],
            ] as const
          ).map(([v, text]) => (
            <label key={v} className={wb.check}>
              <input type="radio" name="wb-rows-mode" checked={form.mode === v} onChange={() => onChange({ ...form, mode: v })} />
              <span>{text}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {form.mode === 'group' ? (
        <Field tool={tool} name="group_count_by" label="Count by column" error={errors.group_count_by}>
          {(p) => <input {...p} className={`${styles.input} ${styles.mono}`} list={colListId} value={form.groupColumn} autoComplete="off" spellCheck={false} onChange={(e) => onChange({ ...form, groupColumn: e.target.value })} />}
        </Field>
      ) : null}

      {form.mode === 'rows' ? (
        <>
          <div className={wb.pair}>
            <Field tool={tool} name="order_by.column" label="Order by" error={errors['order_by.column']}>
              {(p) => (
                <input {...p} className={`${styles.input} ${styles.mono}`} list={colListId} value={form.orderColumn} placeholder="primary key" autoComplete="off" spellCheck={false} onChange={(e) => onChange({ ...form, orderColumn: e.target.value })} />
              )}
            </Field>
            <Field tool={tool} name="order_by.dir" label="Direction" error={errors['order_by.dir']}>
              {(p) => (
                <select {...p} className={styles.select} value={form.orderDir} onChange={(e) => onChange({ ...form, orderDir: e.target.value as 'asc' | 'desc' })}>
                  <option value="asc">asc</option>
                  <option value="desc">desc</option>
                </select>
              )}
            </Field>
          </div>
          <div className={wb.pair}>
            <TextField tool={tool} form={form} name="limit" label="Limit (1 to 15)" errors={errors} onChange={onChange} />
            <TextField tool={tool} form={form} name="offset" label="Offset (0 to 500)" errors={errors} onChange={onChange} />
          </div>
        </>
      ) : null}
    </>
  );
}

export function SearchLogsFields({ form, errors, onChange }: FormProps<SearchLogsForm>): ReactNode {
  const tool = 'search_logs';
  return (
    <>
      <SelectField tool={tool} form={form} name="service" label="Service" errors={errors} onChange={onChange} options={SERVICE_OPTIONS} anyLabel="Any service" />
      <div className={wb.pair}>
        <SelectField tool={tool} form={form} name="level_min" label="Lowest level" errors={errors} onChange={onChange} options={LEVEL_OPTIONS} />
        <SelectField tool={tool} form={form} name="order" label="Order" errors={errors} onChange={onChange} options={['asc', 'desc']} />
      </div>
      <TextField tool={tool} form={form} name="contains" label="Contains (2 to 80 characters, optional)" errors={errors} onChange={onChange} hint="Case-insensitive substring. No patterns." />
      <TextField tool={tool} form={form} name="from" label="From" errors={errors} onChange={onChange} mono hint={TIME_HINT} />
      <TextField tool={tool} form={form} name="to" label="To (exclusive, at most 6 hours after From)" errors={errors} onChange={onChange} mono />
      <TextField tool={tool} form={form} name="limit" label="Limit (1 to 20)" errors={errors} onChange={onChange} />
    </>
  );
}

export function LogContextFields({ form, errors, onChange }: FormProps<LogContextForm>): ReactNode {
  const tool = 'get_log_context';
  return (
    <>
      <TextField tool={tool} form={form} name="id" label="Log line id" errors={errors} onChange={onChange} mono placeholder="LOG-000412" hint="Use an id from a log search result." />
      <div className={wb.pair}>
        <TextField tool={tool} form={form} name="before" label="Lines before (0 to 8)" errors={errors} onChange={onChange} />
        <TextField tool={tool} form={form} name="after" label="Lines after (0 to 8)" errors={errors} onChange={onChange} />
      </div>
      <label className={wb.check}>
        <input type="checkbox" checked={form.same_service} onChange={(e) => onChange({ ...form, same_service: e.target.checked })} />
        <span>Only lines from the same service</span>
      </label>
    </>
  );
}

export function MetricFields({ form, errors, onChange }: FormProps<MetricForm>): ReactNode {
  const tool = 'get_metric';
  return (
    <>
      <SelectField tool={tool} form={form} name="series" label="Series" errors={errors} onChange={onChange} options={SERIES_OPTIONS} />
      <SelectField tool={tool} form={form} name="step" label="Step" errors={errors} onChange={onChange} options={['5m', '15m', '60m']} />
      <TextField tool={tool} form={form} name="from" label="From" errors={errors} onChange={onChange} mono hint={TIME_HINT} />
      <TextField tool={tool} form={form} name="to" label="To" errors={errors} onChange={onChange} mono hint="At most 48 buckets: 4 h at 5m, 12 h at 15m, 48 h at 60m." />
    </>
  );
}

export function ChangesFields({ form, errors, onChange }: FormProps<ChangesForm>): ReactNode {
  const tool = 'list_changes';
  return (
    <>
      <TextField tool={tool} form={form} name="from" label="From" errors={errors} onChange={onChange} mono hint={TIME_HINT} />
      <TextField tool={tool} form={form} name="to" label="To (at most 48 hours after From)" errors={errors} onChange={onChange} mono />
      <div className={wb.pair}>
        <SelectField tool={tool} form={form} name="service" label="Service" errors={errors} onChange={onChange} options={SERVICE_OPTIONS} anyLabel="Any service" />
        <SelectField tool={tool} form={form} name="kind" label="Kind" errors={errors} onChange={onChange} options={['deploy', 'config']} anyLabel="Deploys and config" />
      </div>
      <TextField tool={tool} form={form} name="limit" label="Limit (1 to 20)" errors={errors} onChange={onChange} />
    </>
  );
}

export function DocsFields({ form, errors, onChange }: FormProps<DocsForm>): ReactNode {
  const tool = 'search_docs';
  return (
    <>
      <TextField tool={tool} form={form} name="query" label="Words to find (2 to 100 characters)" errors={errors} onChange={onChange} />
      <SelectField tool={tool} form={form} name="kind" label="Kind" errors={errors} onChange={onChange} options={DOC_KIND_OPTIONS} anyLabel="Any kind" />
      <TextField tool={tool} form={form} name="limit" label="Limit (1 to 5)" errors={errors} onChange={onChange} />
    </>
  );
}
