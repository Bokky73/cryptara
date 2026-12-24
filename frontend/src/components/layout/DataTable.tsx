import React, { useCallback, useMemo, useRef, useState } from 'react';
import { LiveRegion } from '../a11y/LiveRegion';

export type SortDirection = 'ascending' | 'descending';

export interface DataTableColumn<T> {
  key: string;
  header: React.ReactNode;
  /** Render the cell content. */
  render?: (row: T, index: number) => React.ReactNode;
  /** Accessor used for the mobile card label/value when render is not provided. */
  accessor?: (row: T) => React.ReactNode;
  /** Numeric columns get tabular-nums + right alignment. */
  numeric?: boolean;
  /** Truncate long values (addresses, hashes) in the middle with a tooltip + copy. */
  truncate?: boolean;
  /** Hide this column in the mobile card stack. */
  hideOnMobile?: boolean;
  /** Allow the user to sort by this column. */
  sortable?: boolean;
  /** Value used to sort rows for this column. Falls back to the accessor. */
  sortValue?: (row: T) => string | number;
  className?: string;
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  rows: T[];
  rowKey: (row: T, index: number) => string;
  /** Accessible label for the table. */
  ariaLabel?: string;
  /** Force a layout mode; defaults to responsive (cards < 640px). */
  mode?: 'responsive' | 'table';
  emptyMessage?: React.ReactNode;
  onRowClick?: (row: T, index: number) => void;
  /** Rows shown per page. Defaults to 10. */
  pageSize?: number;
}

const MOBILE_BREAKPOINT = 640;

function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`).matches;
  });

  React.useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
    const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    setIsMobile(mql.matches);
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
  }, []);

  return isMobile;
}

/** Middle-truncate a string: 0x1234...abcd */
export function middleTruncate(value: string, head = 6, tail = 4): string {
  if (!value || value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}...${value.slice(-tail)}`;
}

function TruncatedValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleCopy = useCallback(async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      }
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  }, [value]);

  return (
    <span className="inline-flex items-center gap-1">
      <span title={value} aria-label={value} className="font-mono">
        {middleTruncate(value)}
      </span>
      <button
        type="button"
        onClick={handleCopy}
        aria-label={`Copy ${value}`}
        className="rounded px-1 text-xs text-slate-500 hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
      >
        {copied ? '\u2713' : '\u2398'}
      </button>
      <LiveRegion message={copied ? 'Address copied' : ''} />
    </span>
  );
}

function renderCell<T>(col: DataTableColumn<T>, row: T, index: number): React.ReactNode {
  const raw = col.render ? col.render(row, index) : col.accessor ? col.accessor(row) : null;
  if (col.truncate && typeof raw === 'string') {
    return <TruncatedValue value={raw} />;
  }
  return raw;
}

function sortableValue<T>(col: DataTableColumn<T>, row: T): string | number {
  if (col.sortValue) return col.sortValue(row);
  const raw = col.accessor ? col.accessor(row) : null;
  if (typeof raw === 'number' || typeof raw === 'string') return raw;
  return '';
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  ariaLabel,
  mode = 'responsive',
  emptyMessage = 'No data',
  onRowClick,
  pageSize = 10,
}: DataTableProps<T>) {
  const isMobile = useIsMobile();
  const stacked = mode === 'responsive' && isMobile;
  const [sort, setSort] = useState<{ key: string; direction: SortDirection } | null>(null);
  const [page, setPage] = useState(1);

  const sortedRows = useMemo(() => {
    if (!sort) return rows;
    const column = columns.find((col) => col.key === sort.key);
    if (!column) return rows;
    const factor = sort.direction === 'ascending' ? 1 : -1;
    return rows
      .map((row, index) => ({ row, index }))
      .sort((a, b) => {
        const left = sortableValue(column, a.row);
        const right = sortableValue(column, b.row);
        if (typeof left === 'number' && typeof right === 'number') {
          return (left - right) * factor || a.index - b.index;
        }
        return String(left).localeCompare(String(right)) * factor || a.index - b.index;
      })
      .map((entry) => entry.row);
  }, [columns, rows, sort]);

  const safePageSize = Math.max(1, pageSize);
  const pageCount = Math.max(1, Math.ceil(sortedRows.length / safePageSize));
  const currentPage = Math.min(page, pageCount);
  const pagedRows = useMemo(() => {
    const start = (currentPage - 1) * safePageSize;
    return sortedRows.slice(start, start + safePageSize);
  }, [currentPage, safePageSize, sortedRows]);

  if (rows.length === 0) {
    return <div className="py-6 text-center text-sm text-slate-500">{emptyMessage}</div>;
  }

  const toggleSort = (key: string) => {
    setPage(1);
    setSort((previous) => {
      if (!previous || previous.key !== key) return { key, direction: 'ascending' };
      return {
        key,
        direction: previous.direction === 'ascending' ? 'descending' : 'ascending',
      };
    });
  };

  if (stacked) {
    return (
      <ul className="flex flex-col gap-3" aria-label={ariaLabel}>
        {sortedRows.map((row, index) => (
          <li
            key={rowKey(row, index)}
            className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm"
            onClick={onRowClick ? () => onRowClick(row, index) : undefined}
          >
            <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm">
              {columns
                .filter((c) => !c.hideOnMobile)
                .map((col) => (
                  <React.Fragment key={col.key}>
                    <dt className="text-slate-500">{col.header}</dt>
                    <dd
                      className={[
                        'text-right',
                        col.numeric ? 'tabular-nums' : '',
                        col.className ?? '',
                      ].join(' ')}
                    >
                      {renderCell(col, row, index)}
                    </dd>
                  </React.Fragment>
                ))}
            </dl>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="relative w-full space-y-3">
      <div className="w-full overflow-x-auto">
        <table className="w-full border-collapse text-sm" aria-label={ariaLabel}>
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              {columns.map((col) => {
                const active = sort?.key === col.key;
                return (
                  <th
                    key={col.key}
                    scope="col"
                    aria-sort={col.sortable ? (active ? sort.direction : 'none') : undefined}
                    className={[
                      'whitespace-nowrap px-3 py-2 font-medium',
                      col.numeric ? 'text-right tabular-nums' : '',
                      col.className ?? '',
                    ].join(' ')}
                  >
                    {col.sortable ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(col.key)}
                        className="inline-flex items-center gap-1 font-medium hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                      >
                        {col.header}
                        <span aria-hidden="true">
                          {active ? (sort.direction === 'ascending' ? '\u2191' : '\u2193') : '\u2195'}
                        </span>
                      </button>
                    ) : (
                      col.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {pagedRows.map((row, index) => (
              <tr
                key={rowKey(row, index)}
                className="border-b border-slate-100 last:border-0"
                onClick={onRowClick ? () => onRowClick(row, index) : undefined}
              >
                {columns.map((col) => (
                  <td
                    key={col.key}
                    className={[
                      'px-3 py-2',
                      col.numeric ? 'text-right tabular-nums' : '',
                      col.className ?? '',
                    ].join(' ')}
                  >
                    {renderCell(col, row, index)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pageCount > 1 ? (
        <nav className="flex items-center justify-between gap-3 text-xs text-slate-500" aria-label="Pagination">
          <span>
            Page {currentPage} of {pageCount}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPage(currentPage - 1)}
              disabled={currentPage <= 1}
              className="rounded border border-slate-200 px-3 py-1 disabled:opacity-40"
            >
              Previous
            </button>
            <button
              type="button"
              onClick={() => setPage(currentPage + 1)}
              disabled={currentPage >= pageCount}
              className="rounded border border-slate-200 px-3 py-1 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </nav>
      ) : null}
    </div>
  );
}

export default DataTable;
