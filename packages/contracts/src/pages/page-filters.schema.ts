import { z } from 'zod';
import { pageColumnSelectionSchema } from './page-column-reference.schema';

export const PAGE_FILTER_LIMIT = 10;
const filterIdSchema = z.string().min(1).max(64).regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/);
const labelSchema = z.string().trim().min(1).max(100);
export const pageFilterSchema = z.strictObject({
    ...pageColumnSelectionSchema.shape,
    id: filterIdSchema,
    label: labelSchema,
    options: z.array(z.strictObject({
        id: filterIdSchema,
        label: labelSchema,
        value: z.string().max(200).nullable(),
    })).min(1).max(30).refine(options => new Set(options.map(option => option.id)).size === options.length, 'Duplicate option ID'),
});

export const pageFiltersSchema = z.array(pageFilterSchema).min(1).max(PAGE_FILTER_LIMIT)
    .refine(filters => new Set(filters.map(filter => filter.id)).size === filters.length, 'Duplicate filter ID');

// Send only configured IDs, keeping saved values and column references on the server.
export const pageFilterSelectionsSchema = z.array(z.strictObject({ filterId: filterIdSchema, optionId: filterIdSchema }))
    .min(1).max(PAGE_FILTER_LIMIT)
    .refine(items => new Set(items.map(item => item.filterId)).size === items.length, 'Duplicate filter selection');

export type PageFilter = z.infer<typeof pageFilterSchema>;
