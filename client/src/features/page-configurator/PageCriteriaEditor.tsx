import { useEffect, useRef, useState } from 'react';
import {
    isNumericFieldType, isTextFieldType, PAGE_FILTER_LIMIT, PAGE_SUMMARY_LIMIT,
    pageFilterSchema, pageSearchSchema, pageSummarySchema,
    type PageColumnSelection, type PageConfig, type PageFilter, type PageSearchField, type PageSummary,
} from '@auto-admin/contracts/pages';
import type { CatalogResource } from '@auto-admin/contracts/schema-catalog';
import { Button } from '../../shared/ui/Button/Button';
import { Icon } from '../../shared/ui/Icon';
import Modal from '../../shared/ui/Modal/Modal';
import './PageCriteriaEditor.css';

type Props = { config: PageConfig; resources: CatalogResource[]; onChange: (config: PageConfig) => void };
type Column = { column: string; fieldId: number; dataType: string };
type Dialog = { kind: 'search' } | { kind: 'filter'; id?: string } | { kind: 'summary'; id?: string };
type ColumnKey = (selection: PageColumnSelection) => string;
const modeLabels = { exact: 'Точное совпадение', contains: 'Содержит', startsWith: 'Начинается с' };

function makeId(prefix: string) {
    return prefix + Array.from(crypto.getRandomValues(new Uint32Array(3)), part => part.toString(36)).join('_');
}

function newOption() {
    return { id: makeId('option_'), label: '', value: '' };
}

function modesFor(column?: Column): PageSearchField['mode'][] {
    return column && isTextFieldType(column.dataType) ? ['exact', 'contains', 'startsWith'] : ['exact'];
}

function DialogActions({ onClose, canApply, onRemove }: {
    onClose: () => void; canApply: boolean; onRemove?: () => void;
}) {
    return <footer className="criteria-dialog__actions">
        {onRemove && <button className="criteria-editor__text-button criteria-editor__text-button--danger"
            type="button" onClick={onRemove}>Удалить</button>}
        <div>
            <Button type="button" variant="secondary" onClick={onClose}>Отмена</Button>
            <Button type="submit" disabled={!canApply}>Применить</Button>
        </div>
    </footer>;
}

function SearchDialog({ initial, columns, keyOf, onClose, onApply }: {
    initial: PageSearchField[]; columns: Column[]; keyOf: ColumnKey;
    onClose: () => void; onApply: (fields: PageSearchField[]) => void;
}) {
    const [fields, setFields] = useState(initial);
    const available = columns.filter(column => !fields.some(field => keyOf(field) === column.column));
    const parsed = pageSearchSchema.safeParse({ fields });

    return <Modal open onClose={onClose} title="Настроить поиск" className="criteria-modal">
        <form className="criteria-dialog" onSubmit={event => {
            event.preventDefault();
            if (!fields.length || parsed.success) onApply(fields);
        }}>
            <p className="criteria-dialog__hint">Строка попадёт в выдачу, если запрос совпадёт хотя бы с одним из выбранных полей.</p>
            <label>Добавить поле
                <select value="" disabled={!available.length || fields.length >= 10} onChange={event => {
                    const match = available.find(column => column.column === event.target.value);
                    if (match) setFields([...fields, { fieldId: match.fieldId, column: match.column, mode: 'exact' }]);
                }}>
                    <option value="">Выберите поле</option>
                    {available.map(column => <option key={column.column} value={column.column}>{column.column}</option>)}
                </select>
            </label>
            {fields.length > 0 && <ul className="criteria-dialog__list">
                {fields.map((field, index) => {
                    const key = keyOf(field);
                    const modes = modesFor(columns.find(column => column.column === key));
                    return <li className="criteria-dialog__search-row" key={index}>
                        <code>{key}</code>
                        <label>Режим
                            <select value={field.mode} onChange={event => {
                                const mode = modes.find(item => item === event.target.value);
                                if (mode) setFields(fields.map((item, position) => position === index ? { ...item, mode } : item));
                            }}>
                                {!modes.includes(field.mode) && <option value={field.mode}>{modeLabels[field.mode]}</option>}
                                {modes.map(mode => <option key={mode} value={mode}>{modeLabels[mode]}</option>)}
                            </select>
                        </label>
                        <button type="button" className="criteria-editor__text-button" aria-label={`Убрать ${key} из поиска`}
                            onClick={() => setFields(fields.filter((_, position) => position !== index))}>Убрать</button>
                    </li>;
                })}
            </ul>}
            <DialogActions onClose={onClose} canApply={!fields.length || parsed.success} />
        </form>
    </Modal>;
}

function FilterDialog({ initial, columns, keyOf, onClose, onApply, onRemove }: {
    initial?: PageFilter; columns: Column[]; keyOf: ColumnKey;
    onClose: () => void; onApply: (filter: PageFilter) => void; onRemove?: () => void;
}) {
    const [draft, setDraft] = useState<PageFilter>(() => initial ?? {
        id: makeId('filter_'), label: '', fieldId: 0, options: [newOption()],
    });
    const columnKey = draft.fieldId ? keyOf(draft) : '';
    const parsed = pageFilterSchema.safeParse(draft);
    const canApply = parsed.success && columns.some(column => column.column === columnKey);

    return <Modal open onClose={onClose} title={initial ? 'Настроить фильтр' : 'Добавить фильтр'} className="criteria-modal">
        <form className="criteria-dialog" onSubmit={event => {
            event.preventDefault();
            if (canApply) onApply(parsed.data);
        }}>
            <div className="criteria-dialog__pair">
                <label>Поле
                    <select value={columnKey} onChange={event => {
                        const column = columns.find(item => item.column === event.target.value);
                        if (column) setDraft({ ...draft, fieldId: column.fieldId, column: column.column,
                            label: draft.label || column.column.slice(0, 100) });
                    }}>
                        <option value="">Выберите поле</option>
                        {columnKey && !columns.some(column => column.column === columnKey) &&
                            <option value={columnKey}>{columnKey} (недоступно)</option>}
                        {columns.map(column => <option key={column.column} value={column.column}>{column.column}</option>)}
                    </select>
                </label>
                <label>Название фильтра<input maxLength={100} value={draft.label} placeholder="Например, Статус"
                    onChange={event => setDraft({ ...draft, label: event.target.value })} /></label>
            </div>
            <fieldset className="criteria-dialog__options">
                <legend>Варианты выбора</legend>
                {draft.options.map((option, index) => {
                    const updateOption = (patch: Partial<typeof option>) => setDraft({
                        ...draft, options: draft.options.map(item => item.id === option.id ? { ...item, ...patch } : item),
                    });
                    return <div className="criteria-dialog__option" key={option.id}>
                        <label>Подпись<input aria-label={`Подпись варианта ${index + 1}`} maxLength={100} value={option.label}
                            onChange={event => updateOption({ label: event.target.value })} /></label>
                        <label>Значение<input aria-label={`Значение варианта ${index + 1}`} maxLength={200}
                            disabled={option.value === null} value={option.value ?? ''}
                            onChange={event => updateOption({ value: event.target.value })} /></label>
                        <label className="criteria-dialog__null"><input type="checkbox" checked={option.value === null}
                            onChange={event => updateOption({ value: event.target.checked ? null : '' })} /> NULL</label>
                        <button type="button" disabled={draft.options.length === 1} className="criteria-editor__text-button"
                            aria-label={`Убрать вариант ${index + 1}`}
                            onClick={() => setDraft({ ...draft, options: draft.options.filter(item => item.id !== option.id) })}>Убрать</button>
                    </div>;
                })}
                <button type="button" className="criteria-editor__text-button" disabled={draft.options.length >= 30}
                    onClick={() => setDraft({ ...draft, options: [...draft.options, newOption()] })}>+ Добавить вариант</button>
            </fieldset>
            <DialogActions onClose={onClose} canApply={canApply} onRemove={onRemove} />
        </form>
    </Modal>;
}

function SummaryDialog({ initial, columns, keyOf, hasJoins, onClose, onApply, onRemove }: {
    initial?: PageSummary; columns: Column[]; keyOf: ColumnKey; hasJoins: boolean;
    onClose: () => void; onApply: (summary: PageSummary) => void; onRemove?: () => void;
}) {
    const [id] = useState(() => initial?.id ?? makeId('summary_'));
    const [target, setTarget] = useState(initial?.operation === 'sum' ? keyOf(initial) : 'count');
    const [label, setLabel] = useState(initial?.label ?? 'Количество строк');
    const [scope, setScope] = useState<PageSummary['scope']>(initial?.scope ?? 'filtered');
    const column = columns.find(item => item.column === target);
    const parsed = pageSummarySchema.safeParse(target === 'count' ? { id, label, scope, operation: 'count' }
        : { id, label, scope, operation: 'sum', fieldId: column?.fieldId, column: column?.column });

    return <Modal open onClose={onClose} title={initial ? 'Настроить итог' : 'Добавить итог'} className="criteria-modal">
        <form className="criteria-dialog" onSubmit={event => {
            event.preventDefault();
            if (parsed.success) onApply(parsed.data);
        }}>
            <div className="criteria-dialog__pair">
                <label>Показатель
                    <select value={target} onChange={event => {
                        const next = event.target.value;
                        const previousDefault = target === 'count' ? 'Количество строк' : `Сумма · ${target}`.slice(0, 100);
                        setTarget(next);
                        if (label === previousDefault || !label) setLabel(next === 'count' ? 'Количество строк' : `Сумма · ${next}`.slice(0, 100));
                    }}>
                        <option value="count">Количество строк</option>
                        {target !== 'count' && !column && <option value={target}>{target} (недоступно)</option>}
                        {columns.map(item => <option key={item.column} value={item.column}>Сумма · {item.column}</option>)}
                    </select>
                </label>
                <label>Название<input value={label} maxLength={100} onChange={event => setLabel(event.target.value)} /></label>
            </div>
            <label>Какие строки учитывать
                <select value={scope} onChange={event => setScope(event.target.value === 'all' ? 'all' : 'filtered')}>
                    <option value="filtered">С учётом поиска и фильтров</option>
                    <option value="all">Все доступные строки</option>
                </select>
            </label>
            {hasJoins && <p className="criteria-dialog__hint">Итоги считаются по строкам после соединения таблиц. Одна запись может учитываться несколько раз.</p>}
            <DialogActions onClose={onClose} canApply={parsed.success} onRemove={onRemove} />
        </form>
    </Modal>;
}

export function PageCriteriaEditor({ config, resources, onChange }: Props) {
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const searchTrigger = useRef<HTMLButtonElement>(null);
    const dialogTrigger = useRef<HTMLButtonElement | null>(null);

    useEffect(() => {
        if (dialog || !dialogTrigger.current) return;
        const trigger = dialogTrigger.current;
        dialogTrigger.current = null;
        (trigger.isConnected && !trigger.disabled ? trigger : searchTrigger.current)?.focus();
    }, [dialog]);

    function openDialog(next: Dialog, trigger: HTMLButtonElement) {
        dialogTrigger.current = trigger;
        setDialog(next);
    }
    const primary = resources.find(resource => resource.id === config.source.resourceId);
    const bindings = [
        { qualifier: primary?.tableName, resource: primary },
        ...(config.joins ?? []).map(join => ({
            qualifier: join.alias, resource: resources.find(resource => resource.id === join.resourceId),
        })),
    ];
    const columns = bindings.flatMap(({ qualifier, resource }) => !qualifier || !resource ? [] :
        resource.fields.filter(field => field.allowedDisplays.length > 0).map(field => ({
            column: qualifier + '.' + field.name, fieldId: field.id, dataType: field.dataType,
        })));
    const searchColumns = columns.filter(field => isTextFieldType(field.dataType) || isNumericFieldType(field.dataType));
    const sumColumns = columns.filter(field => isNumericFieldType(field.dataType));
    const summaries = config.summaries ?? [];
    const search = config.search?.fields ?? [];
    const filters = config.filters ?? [];
    const keyOf: ColumnKey = selection => selection.column
        ?? columns.find(field => field.fieldId === selection.fieldId && field.column.startsWith(primary?.tableName + '.'))?.column
        ?? String(selection.fieldId);
    const close = () => setDialog(null);
    const activeFilter = dialog?.kind === 'filter' ? filters.find(item => item.id === dialog.id) : undefined;
    const activeSummary = dialog?.kind === 'summary' ? summaries.find(item => item.id === dialog.id) : undefined;

    function changeFilters(next: PageFilter[]) {
        onChange({ ...config, filters: next.length ? next : undefined });
        close();
    }

    function changeSummaries(next: PageSummary[]) {
        onChange({ ...config, summaries: next.length ? next : undefined });
        close();
    }

    return <div className="criteria-editor">
        <div className="page-table__summary criteria-editor__summaries" aria-label="Итоги">
            {summaries.map(summary => <button type="button" key={summary.id} aria-haspopup="dialog"
                className="criteria-editor__summary" aria-label={`Настроить итог «${summary.label}»`}
                onClick={event => openDialog({ kind: 'summary', id: summary.id }, event.currentTarget)}>
                <span>{summary.label}</span><strong aria-hidden="true">—</strong>
            </button>)}
            {summaries.length < PAGE_SUMMARY_LIMIT && <button type="button" className="criteria-editor__add criteria-editor__add--summary"
                aria-haspopup="dialog" onClick={event => openDialog({ kind: 'summary' }, event.currentTarget)}>
                <span aria-hidden="true">+</span> Добавить итог
            </button>}
        </div>
        <div className="page-table__header criteria-editor__toolbar">
            <button type="button" className="page-table__search criteria-editor__search"
                aria-haspopup="dialog" aria-label="Настроить поиск"
                ref={searchTrigger} onClick={event => openDialog({ kind: 'search' }, event.currentTarget)}>
                <Icon icon="message-circle-search" />
                <span>Поиск по таблице</span>
                <small>{search.length || 'Настроить'}</small>
            </button>
            <div className="resource-filters criteria-editor__filters" aria-label="Фильтры">
                {filters.map(filter => <div className="criteria-editor__filter" key={filter.id}>
                    <label><span>{filter.label}</span>
                        <select defaultValue="">
                            <option value="">Все</option>
                            {filter.options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                        </select>
                    </label>
                    <button type="button" className="criteria-editor__text-button" aria-haspopup="dialog"
                        aria-label={`Редактировать фильтр «${filter.label}»`}
                        onClick={event => openDialog({ kind: 'filter', id: filter.id }, event.currentTarget)}>Редактировать</button>
                </div>)}
                {filters.length < PAGE_FILTER_LIMIT && <button type="button" className="criteria-editor__add criteria-editor__add--filter"
                    disabled={!columns.length} aria-haspopup="dialog" onClick={event => openDialog({ kind: 'filter' }, event.currentTarget)}>
                    <span aria-hidden="true">+</span> Добавить фильтр
                </button>}
            </div>
        </div>
        {dialog?.kind === 'search' && <SearchDialog initial={search} columns={searchColumns} keyOf={keyOf} onClose={close} onApply={fields => {
            onChange({ ...config, search: fields.length ? { fields } : undefined });
            close();
        }} />}
        {dialog?.kind === 'filter' && <FilterDialog initial={activeFilter} columns={columns} keyOf={keyOf} onClose={close}
            onApply={filter => changeFilters(activeFilter ? filters.map(item => item.id === filter.id ? filter : item) : [...filters, filter])}
            onRemove={activeFilter && (() => changeFilters(filters.filter(item => item.id !== activeFilter.id)))} />}
        {dialog?.kind === 'summary' && <SummaryDialog initial={activeSummary} columns={sumColumns} keyOf={keyOf}
            hasJoins={Boolean(config.joins?.length)} onClose={close}
            onApply={summary => changeSummaries(activeSummary ? summaries.map(item => item.id === summary.id ? summary : item) : [...summaries, summary])}
            onRemove={activeSummary && (() => changeSummaries(summaries.filter(item => item.id !== activeSummary.id)))} />}
    </div>;
}
