import { isNumericFieldType } from '@auto-admin/contracts/pages';
import type { FieldCondition } from '@auto-admin/contracts/query';
import { numericSearchCondition } from './numeric-search-condition';

export function pageFilterCondition(value: string | null, dataType: string): FieldCondition | undefined {
    if (value === null) return { _null: true };
    if (isNumericFieldType(dataType)) return numericSearchCondition(value.trim(), dataType);
    if (['boolean', 'bool'].includes(dataType.toLowerCase())) {
        if (value === 'true' || value === 'false') return { _eq: value === 'true' };
        return;
    }
    return { _eq: value };
}
