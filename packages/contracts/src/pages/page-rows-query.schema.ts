import { pageFilterSelectionsSchema } from './page-filters.schema';
import z from "zod";
import { PAGE_CONFIG_LIMITS } from "./page-config.schema";

export const PAGE_ROWS_QUERY_LIMITS = {
    maxOffset: 100_000,
    maxSearchLength: 200,
} as const;

export const pageRowsQuerySchema = z.strictObject({
    limit: z.number().int().min(1).max(PAGE_CONFIG_LIMITS.pageSize).optional(),
    offset: z.number().int().min(0).max(PAGE_ROWS_QUERY_LIMITS.maxOffset).default(0),
    sort: z.strictObject({
        field: z.string().min(1).max(64),
        direction: z.enum(['asc', 'desc']),
    }).optional(),
    filters: pageFilterSelectionsSchema.optional(),
    search: z.string().trim().max(PAGE_ROWS_QUERY_LIMITS.maxSearchLength).optional(),
});

export type PageRowsQuery = z.infer<typeof pageRowsQuerySchema>;
// Caller input before Zod applies defaults (offset may be omitted).
export type PageRowsParams = z.input<typeof pageRowsQuerySchema>;
