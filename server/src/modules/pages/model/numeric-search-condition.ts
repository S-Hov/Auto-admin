import { exactDecimalSchema, type FieldCondition } from '@auto-admin/contracts/query';

export function numericSearchCondition(text: string, dataType: string): FieldCondition | undefined {
    const type = dataType.trim().toLowerCase();
    const decimal = type === 'decimal' || type === 'numeric';
    const approximate = ['float', 'double', 'double precision', 'real'].includes(type);
    if (approximate) {
        if (!/^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(text)) return;
        const value = Number(text);
        if (Number.isFinite(value)) return { _eq: type === 'float' ? Math.fround(value) : value };
        return;
    }
    if (!(decimal ? /^[+-]?\d+(?:\.\d+)?$/ : /^[+-]?\d+$/).test(text)) return;
    const [whole, fraction = ''] = text.replace(/^[+-]/, '').split('.');
    const digits = whole.replace(/^0+(?=\d)/, '');
    const fractionDigits = fraction.replace(/0+$/, '');
    const normalized = `${text.startsWith('-') ? '-' : ''}${digits}${fractionDigits ? '.' + fractionDigits : ''}`;
    const parsed = exactDecimalSchema.safeParse(normalized);
    if (parsed.success) return { _decimal_eq: parsed.data };
}
