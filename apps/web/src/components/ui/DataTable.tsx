import type { ReactNode } from 'react';

export interface RuleProps {
  strong?: boolean;
}

export function Rule({ strong = false }: RuleProps) {
  return <hr className={strong ? 'kb-rule kb-rule--strong' : 'kb-rule'} />;
}

export interface SectionHeaderProps {
  title: string;
  meta?: string;
  action?: ReactNode;
}

export function SectionHeader({ title, meta, action }: SectionHeaderProps) {
  return (
    <header className="kb-section-header">
      <h2 className="kb-section-title">{title}</h2>
      {action ?? (meta ? <span className="kb-section-meta">{meta}</span> : null)}
    </header>
  );
}

export interface StatValueProps {
  label: string;
  value: string | number;
  size?: 'sm' | 'md' | 'lg';
  tone?: 'default' | 'green' | 'red';
}

export function StatValue({ label, value, size = 'md', tone = 'default' }: StatValueProps) {
  const classes = [
    'kb-stat-value',
    size === 'sm' ? 'kb-stat-value--sm' : '',
    size === 'lg' ? 'kb-stat-value--lg' : '',
    tone === 'green' ? 'kb-stat-value--green' : '',
    tone === 'red' ? 'kb-stat-value--red' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="kb-stat">
      <span className="kb-stat-label">{label}</span>
      <span className={classes}>{value}</span>
    </div>
  );
}

export interface DataTableColumn<Row> {
  key: string;
  header: string;
  align?: 'left' | 'right';
  render: (row: Row) => ReactNode;
}

export interface DataTableProps<Row> {
  caption: string;
  columns: readonly DataTableColumn<Row>[];
  rows: readonly Row[];
  getRowKey: (row: Row) => string;
}

export function DataTable<Row>({ caption, columns, rows, getRowKey }: DataTableProps<Row>) {
  return (
    <div className="kb-table-wrap">
      <table className="kb-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={column.align === 'right' ? 'is-num' : undefined}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={getRowKey(row)}>
              {columns.map((column) => (
                <td key={column.key} className={column.align === 'right' ? 'is-num' : undefined}>
                  {column.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
