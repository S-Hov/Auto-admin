import { pageColumnSelectionSchema } from './page-column-reference.schema';
import z from "zod";

export const pageSearchFieldSchema = z.strictObject({
    ...pageColumnSelectionSchema.shape,
    mode: z.enum(['exact', 'contains', 'startsWith']),
})

export const pageSearchSchema = z.strictObject({
    fields: z.array(pageSearchFieldSchema).min(1).max(10),
}).superRefine((data, ctx) => {
    const fieldIds = new Set<string>();
    for (const [index, field] of data.fields.entries()) {
        const key = JSON.stringify([field.column, field.fieldId]);
        if (fieldIds.has(key)) {
            ctx.addIssue({
                code: 'custom',
                message: `Duplicate fieldId ${field.fieldId}`,
                path: ['fields', index, 'fieldId'],
            });
        }
        fieldIds.add(key);
    }
});

export type PageSearchField = z.infer<typeof pageSearchFieldSchema>;
export type PageSearch = z.infer<typeof pageSearchSchema>;