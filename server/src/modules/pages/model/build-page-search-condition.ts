import { ERROR_CODES, type ErrorCode } from "@auto-admin/contracts/common";
import type { PageConfig, PageSearchField } from "@auto-admin/contracts/pages";
import type { FieldCondition, WhereClause } from "@auto-admin/contracts/query";
import type { CachedSchemaCatalog } from "../../../core/schema-catalog";
import { isTextFieldType } from "../../../core/schema-catalog/types/field-type-category";
import { badRequest } from "../../../shared/api/errors/error-helpers";
import { isPageSearchCompatible } from "../schema/page-search-compatibility";
import { numericSearchCondition } from "./numeric-search-condition";
import { resolvePageSources } from "./resolve-page-sources";

type PageSearchCondition =
    | { kind: "where"; where: WhereClause }
    | { kind: "no-match" };

const textOperators = {
    exact: "_eq",
    contains: "_contains",
    startsWith: "_starts_with",
} as const satisfies Record<PageSearchField["mode"], keyof FieldCondition>;

function invalidSearch(
    field: string,
    code: ErrorCode = ERROR_CODES.VALIDATION_INVALID_VALUE,
): never {
    throw badRequest(ERROR_CODES.COMMON_VALIDATION_FAILED, {
        details: [{ field, code }],
    });
}

export function buildPageSearchCondition(
    config: Pick<PageConfig, "source" | "search" | "joins">,
    catalog: CachedSchemaCatalog,
    searchText?: string,
    sources = searchText ? resolvePageSources(config, catalog) : undefined,
): PageSearchCondition | undefined {
    if (!searchText || !sources) return undefined;
    if (!config.search) return invalidSearch("search");

    const conditions: WhereClause[] = [];
    for (const [index, searchField] of config.search.fields.entries()) {
        const path = `config.search.fields.${index}`;
        const { field, reference } = sources.resolveColumn(searchField, `${path}.fieldId`);
        if (!isPageSearchCompatible(searchField, field)) {
            return invalidSearch(`${path}.mode`, ERROR_CODES.PAGE_SEARCH_INCOMPATIBLE);
        }
        const condition = isTextFieldType(field.dataType)
            ? { [textOperators[searchField.mode]]: searchText }
            : numericSearchCondition(searchText, field.dataType);
        if (condition) conditions.push({ [reference]: condition });
    }

    return conditions.length === 0
        ? { kind: "no-match" }
        : { kind: "where", where: { _or: conditions } };
}
