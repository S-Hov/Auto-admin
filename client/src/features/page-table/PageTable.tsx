import { useEffect, useState } from 'react';
import {
    PAGE_ROWS_QUERY_LIMITS,
    type PageData,
    type PageField,
    type PageRowsQuery,
    type PageRowsResult,
    type PageSummariesResult,
} from '@auto-admin/contracts/pages';
import { useTranslation } from 'react-i18next';
import { pages } from '../../shared/api/pages';
import { apiMessage } from '../../shared/i18n/api-message';
import { Button } from '../../shared/ui/Button/Button';
import { PageTableCell } from './PageTableCell';
import './PageTable.css';
import { Input } from '../../shared/ui/Input/Input';
import { Icon } from '../../shared/ui/Icon';
import { Raccoon } from '../../shared/ui/Raccoon/Raccoon';
import { getErrorVariant } from '../../shared/ui/StatusPanel/get-error-variant';

type RowsState =
    | { kind: 'ready'; data: PageRowsResult }
    | { kind: 'error'; error: unknown }
    | { kind: 'stale' };

type SummaryState = { kind: 'ready'; data: PageSummariesResult }
    | { kind: 'error'; error: unknown }
    | { kind: 'stale' };
type TableQuery = PageRowsQuery & { limit: number };


export function PageTable({ page, onReloadPage }: { page: PageData; onReloadPage: () => void }) {
    const { t } = useTranslation('pageTable');
    const { pageId, revision, config } = page;
    const { pagination, sorting } = config.list;
    const [query, setQuery] = useState<TableQuery>({ offset: 0, limit: pagination.defaultPageSize });
    const [response, setResponse] = useState<{ query: TableQuery; state: RowsState } | null>(null);
    const [searchInput, setSearchInput] = useState('');
    const [summaryRetry, setSummaryRetry] = useState(0);
    const [summaryResponse, setSummaryResponse] = useState<{ key: string; state: SummaryState } | null>(null);
    const hasSummaries = Boolean(config.summaries?.length);
    const hasFilteredSummaries = config.summaries?.some(item => item.scope === 'filtered');
    const summarySearch = hasFilteredSummaries ? query.search : undefined;
    const summaryFilters = hasFilteredSummaries ? query.filters : undefined;
    const summaryKey = JSON.stringify([pageId, revision, summarySearch, summaryFilters, summaryRetry]);
    const summaryState = summaryResponse?.key === summaryKey ? summaryResponse.state : null;
    const state = response?.query === query ? response.state : null;

    useEffect(() => {
        const controller = new AbortController();

        async function loadRows() {
            try {
                const { data } = await pages.getRows(pageId, query, { signal: controller.signal });
                if (controller.signal.aborted) return;

                setResponse({
                    query,
                    state: data.revision === revision ? { kind: 'ready', data } : { kind: 'stale' },
                });
            } catch (error) {
                if (!controller.signal.aborted) setResponse({ query, state: { kind: 'error', error } });
            }
        }

        void loadRows();
        return () => controller.abort();
    }, [pageId, revision, query]);

    useEffect(() => {
        const normalized = searchInput.trim() || undefined;
        const timeout = window.setTimeout(() => setQuery(previous => previous.search === normalized
            ? previous : { ...previous, search: normalized, offset: 0 }), 300);
        return () => window.clearTimeout(timeout);
    }, [searchInput]);

    useEffect(() => {
        if (!hasSummaries) return;
        const controller = new AbortController();
        async function loadSummaries() {
            try {
                const { data } = await pages.getSummaries(pageId, { search: summarySearch, filters: summaryFilters }, { signal: controller.signal });
                if (!controller.signal.aborted) setSummaryResponse({
                    key: summaryKey, state: data.revision === revision ? { kind: 'ready', data } : { kind: 'stale' },
                });
            } catch (error) {
                if (!controller.signal.aborted) setSummaryResponse({ key: summaryKey, state: { kind: 'error', error } });
            }
        }
        void loadSummaries();
        return () => controller.abort();
    }, [hasSummaries, pageId, revision, summarySearch, summaryFilters, summaryKey]);

    const fieldsById = new Map(config.fields.map(field => [field.id, field]));
    const columns = config.list.columns.map(id => fieldsById.get(id)!);
    const activeSort = query.sort ?? sorting.default[0];
    const result = state?.kind === 'ready' ? state.data : null;
    const nextOffset = query.offset + query.limit;
    const isLoading = state === null;

    function sortBy(field: PageField) {
        const direction = activeSort?.field === field.id && activeSort.direction === 'asc' ? 'desc' : 'asc';
        setQuery({ ...query, offset: 0, sort: { field: field.id, direction } });
    }

    const paginationControls = (
        <nav aria-label={t('pagination')} className="page-table__pagination">
            <span className="page-table__pagination-range">{result && result.rows.length > 0 ? `${result.pagination.offset + 1}–${result.pagination.offset + result.rows.length}` : null}</span>
            <div className='page-table__controls'>
                <label className="page-table__size">
                    <span>{t('pageSize')}</span>
                    <select
                        value={query.limit}
                        onChange={event => setQuery({ ...query, limit: Number(event.target.value), offset: 0 })}
                    >
                        {pagination.pageSizeOptions.map(size => <option key={size} value={size}>{size}</option>)}
                    </select>
                </label>
                <div className="page-table__navigation" role="group" aria-label={t('pagination')}>
                    <Button type="button" variant="secondary" disabled={query.offset === 0}
                        onClick={() => setQuery({ ...query, offset: query.offset - query.limit })}>
                        {t('previous')}
                    </Button>
                    <strong role="status">{query.offset / query.limit + 1 }</strong>
                    <Button type="button" variant="secondary"
                        disabled={!result?.pagination.hasMore || nextOffset > PAGE_ROWS_QUERY_LIMITS.maxOffset}
                        onClick={() => setQuery({ ...query, offset: nextOffset })}>
                        {t('next')}
                    </Button>
                </div>
            </div>
        </nav>
    );

    return (
        <div className="page-table">
            {config.summaries && <div className="page-table__summary" aria-label={t('summaries')} aria-busy={!summaryState}>
                {!summaryState && <p role="status">{t('loadingSummaries')}</p>}
                {summaryState?.kind === 'ready' && config.summaries.map(summary => {
                    const item = summaryState.data.items.find(value => value.id === summary.id);
                    return <div key={summary.id}><span>{summary.label}</span>
                        <strong>{item?.value ?? '—'}</strong></div>;
                })}
                {summaryState?.kind === 'error' && <div>
                    <p role="alert">{apiMessage(summaryState.error)}</p>
                    <Button type="button" variant="secondary" onClick={() => setSummaryRetry(previous => previous + 1)}>{t('retry')}</Button>
                </div>}
                {summaryState?.kind === 'stale' && <div>
                    <p role="alert">{t('stale')}</p>
                    <Button type="button" variant="secondary" onClick={onReloadPage}>{t('reload')}</Button>
                </div>}
            </div>}
            {(config.search || config.filters) && <div className="page-table__header">
                {config.search && <label className="page-table__search">
                    <Icon icon="message-circle-search" />
                    <Input type="search" aria-label={t('search')} placeholder={t('search')}
                        value={searchInput} maxLength={PAGE_ROWS_QUERY_LIMITS.maxSearchLength}
                        onChange={event => setSearchInput(event.target.value)} />
                </label>}
                {config.filters && <div className="resource-filters">
                    {config.filters.map(filter => <label key={filter.id}>
                        <span>{filter.label}</span>
                        <select value={query.filters?.find(item => item.filterId === filter.id)?.optionId ?? ''}
                            onChange={event => {
                                const optionId = event.target.value;
                                setQuery(previous => {
                                    const filters = (previous.filters ?? []).filter(item => item.filterId !== filter.id);
                                    if (optionId) filters.push({ filterId: filter.id, optionId });
                                    return { ...previous, offset: 0, filters: filters.length ? filters : undefined };
                                });
                            }}>
                            <option value="">{t('allOptions')}</option>
                            {filter.options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                        </select>
                    </label>)}
                </div>}
            </div>}

            {paginationControls}

            <div className="page-table__scroll" role="region" aria-label={page.name} tabIndex={0}>
                <table aria-label={page.name}>
                    <thead>
                        <tr>
                            <th className="data-table__selection">
                                <Input
                                    type="checkbox"
                                    aria-label={t('selectAll')}
                                    title={t('selectAll')}
                                />
                            </th>
                            {columns.map(field => {
                                const direction = activeSort?.field === field.id ? activeSort.direction : undefined;
                                return (
                                    <th
                                        key={field.id}
                                        scope="col"
                                        aria-sort={direction && (direction === 'asc' ? 'ascending' : 'descending')}
                                    >
                                        {sorting.allowed.includes(field.id) ? (
                                            <button type="button" className="page-table__sort" onClick={() => sortBy(field)}>
                                                {field.label}
                                                <span aria-hidden="true">{direction === 'asc' ? '↑' : direction === 'desc' ? '↓' : '↕'}</span>
                                            </button>
                                        ) : field.label}
                                    </th>
                                );
                            })}
                        </tr>
                    </thead>
                    <tbody aria-busy={isLoading}>
                        {result?.rows.map((row, index) => (
                            <tr key={result.pagination.offset + index}>
                                <td className="data-table__selection">
                                    <Input type="checkbox" />
                                </td>
                                {columns.map(field => (

                                    <td key={field.id}><PageTableCell field={field} value={row[field.id]} /></td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            {isLoading && <p className="page-table__message" role="status">{t('loading')}</p>}
            {result?.rows.length === 0 && (
                <div className="page-table__message" role="status">
                    <Raccoon variant="playing" className="raccoon--compact" />
                    <p>{t(query.offset ? 'emptyPage' : 'empty')}</p>
                </div>
            )}
            {state?.kind === 'error' && (
                <div className="page-table__message">
                    <Raccoon variant={getErrorVariant(state.error)} className="raccoon--compact" />
                    <p role="alert">{apiMessage(state.error)}</p>
                    <Button type="button" variant="secondary" onClick={() => setQuery({ ...query })}>{t('retry')}</Button>
                </div>
            )}
            {state?.kind === 'stale' ? (
                <div className="page-table__message">
                    <Raccoon variant="confused" className="raccoon--compact" />
                    <p role="alert">{t('stale')}</p>
                    <Button type="button" variant="secondary" onClick={onReloadPage}>{t('reload')}</Button>
                </div>
            ) : paginationControls}
        </div>
    );
}
