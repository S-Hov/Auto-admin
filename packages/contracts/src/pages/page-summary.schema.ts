import { z } from 'zod';
import { apiResponseSchema, positiveIdSchema } from '../common';
import { pageColumnSelectionSchema } from './page-column-reference.schema';

export const PAGE_SUMMARY_LIMIT = 10;
const summaryShape = {
    id: z.string().min(1).max(64).regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/),
    label: z.string().trim().min(1).max(100),
    scope: z.enum(['all', 'filtered']),
};

export const pageSummarySchema = z.discriminatedUnion('operation', [
    z.strictObject({ ...summaryShape, operation: z.literal('count') }),
    z.strictObject({ ...summaryShape, ...pageColumnSelectionSchema.shape, operation: z.literal('sum') }),
]);
export const pageSummariesSchema = z.array(pageSummarySchema).min(1).max(PAGE_SUMMARY_LIMIT)
    .refine(items => new Set(items.map(item => item.id)).size === items.length, 'Duplicate summary ID');
export const pageSummariesResultSchema = z.strictObject({
    pageId: positiveIdSchema,
    revision: positiveIdSchema,
    items: z.array(z.strictObject({ id: summaryShape.id, value: z.string().max(256).nullable() })).max(PAGE_SUMMARY_LIMIT),
});
export const pageSummariesResponseSchema = apiResponseSchema(pageSummariesResultSchema);
export type PageSummary = z.infer<typeof pageSummarySchema>;
export type PageSummariesResult = z.infer<typeof pageSummariesResultSchema>;
