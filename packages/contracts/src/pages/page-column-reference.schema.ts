import { z } from 'zod';

export const pageColumnReferenceSchema = z.string().regex(/^[^.`\x00*]{1,64}\.[^.`\x00*]{1,64}$/);
export const pageColumnSelectionSchema = z.strictObject({
    fieldId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    column: pageColumnReferenceSchema.optional(),
});
export type PageColumnSelection = z.infer<typeof pageColumnSelectionSchema>;
