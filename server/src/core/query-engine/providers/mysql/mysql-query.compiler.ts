import { exactDecimalSchema } from '@auto-admin/contracts/query';
import type { QueryCompiler } from "../../contracts/query-compiler.interface";
import type { CompiledQuery } from "../../types/compiled-query.types";
import type {
    ComparisonOperator,
    CreateQuery,
    DeleteQuery,
    FieldCondition,
    JoinClause,
    LogicalOperators,
    ReadQuery,
    SortClause,
    UnifiedQuery,
    UpdateQuery,
    WhereClause,
} from "@auto-admin/contracts/query";

export type LogicalKey = keyof LogicalOperators;

interface SqlFragment {
    sql: string;
    params: unknown[];
}

export class MySqlCompiler implements QueryCompiler {
    // Универсальный метод
    compile(query: UnifiedQuery): CompiledQuery {
        switch (query.action) {
            case "read":
                return MySqlCompiler.compileRead(query);
            case "create":
                return MySqlCompiler.compileCreate(query);
            case "update":
                return MySqlCompiler.compileUpdate(query);
            case "delete":
                return MySqlCompiler.compileDelete(query);
            default:
                throw new Error(`Unsupported action: ${(query as any).action}`);
        }
    }

    // Экранируем идентификаторы (таблицы, колонки) для MySQL
    static escapeIdentifier(identifier: string): string {
        if (identifier === "*") return "*";

        return identifier
            .split(".")
            .map((part) => `\`${part.replace(/`/g, "")}\``)
            .join(".");
    }

    // Экранируем значения для MySQL
    static escapeLikeText(value: string): string {
        return value.replace(/[!%_]/g, "!$&");
    }

    // Запрос на чтение
    static compileRead(query: ReadQuery): CompiledQuery {
        let sql = "";
        const params: unknown[] = [];

        const table = MySqlCompiler.escapeIdentifier(query.table);
        let select: string[] | "*" = [];

        if (Array.isArray(query.select) && query.select.length > 0) {
            select = query.select.map((field) => {
                const column = MySqlCompiler.escapeIdentifier(field);
                if (!query.qualifiedOutput || field.endsWith('*')) return column;
                return column + ' AS ' + '`' + field.replaceAll('`', '``') + '`';
            });
        } else {
            select = "*";
        }

        const selectSql = query.aggregates
            ? query.aggregates.map((aggregate, index) => {
                const expression = aggregate.operation === 'count'
                    ? 'COUNT(*)' : `SUM(${MySqlCompiler.escapeIdentifier(aggregate.field)})`;
                return `CAST(${expression} AS CHAR) AS summary_${index}`;
            }).join(', ')
            : Array.isArray(select) ? select.join(", ") : select;

        sql += `SELECT ${selectSql} FROM ${table} `;

        if (query.joins) {
            const joinsSql = MySqlCompiler.compileJoins(query.joins);
            if (joinsSql) {
                sql += joinsSql;
            }
        }

        if (query.where) {
            const whereRes = MySqlCompiler.compileWhere(query.where);
            if (whereRes && whereRes.sql) {
                sql += " WHERE " + whereRes.sql;
                params.push(...whereRes.params);
            }
        }

        if (query.sort) {
            const sortSql = MySqlCompiler.compileSort(query.sort);
            if (sortSql) {
                sql += " " + sortSql;
            }
        }

        if (query.limit !== undefined) {
            sql += ` LIMIT ?`;
            params.push(query.limit);
        }

        if (query.offset !== undefined) {
            sql += ` OFFSET ?`;
            params.push(query.offset);
        }

        return {
            resultType: "rows",
            sql,
            params,
        };
    }

    // Условия
    static compileWhere(where?: WhereClause): SqlFragment {
        if (!where || Object.keys(where).length === 0) {
            return {
                sql: "",
                params: [],
            };
        }

        const comparisonOperators: Record<ComparisonOperator, string> = {
            _eq: "=",
            _decimal_eq: "=",
            _neq: "!=",
            _gt: ">",
            _gte: ">=",
            _lt: "<",
            _lte: "<=",
            _in: "IN",
            _nin: "NOT IN",
            _like: "LIKE",
            _ilike: "LIKE",
            _contains: "LIKE",
            _starts_with: "LIKE",
            _null: "IS NULL",
            _not_null: "IS NOT NULL",
        };

        const clauses: string[] = []; // сюда складываем готовые куски условий: ["`status` = ?", "`age` >= ?"]
        const params: unknown[] = []; // сюда по порядку складываем их значения: ["active", 18]

        const whereEntries = Object.entries(where);
        for (const [entryKey, entryValue] of whereEntries) {
            if (MySqlCompiler.isLogicalOperator(entryKey)) {
                if (entryKey === "_and") {
                    const items = entryValue as WhereClause[];
                    const compiledSubQueries = items.map((item) =>
                        MySqlCompiler.compileWhere(item),
                    );
                    const compiledConditions = compiledSubQueries
                        .map((subQuery) => subQuery.sql)
                        .filter((sql) => sql.length > 0);
                    if (compiledConditions.length === 0) continue;
                    // compiledConditions — это массив строк ["`age` >= ?", "`status` = ?"]
                    clauses.push(`(${compiledConditions.join(" AND ")})`);
                    params.push(
                        ...compiledSubQueries.flatMap(
                            (subQuery) => subQuery.params,
                        ),
                    );
                } else if (entryKey === "_or") {
                    const items = entryValue as WhereClause[];
                    const compiledSubQueries = items.map((item) =>
                        MySqlCompiler.compileWhere(item),
                    );
                    const compiledConditions = compiledSubQueries
                        .map((subQuery) => subQuery.sql)
                        .filter((sql) => sql.length > 0);
                    if (compiledConditions.length === 0) continue;
                    clauses.push(`(${compiledConditions.join(" OR ")})`);
                    params.push(
                        ...compiledSubQueries.flatMap(
                            (subQuery) => subQuery.params,
                        ),
                    );
                } else if (entryKey === "_not") {
                    const items = entryValue as WhereClause;
                    const compiledSubQueries =
                        MySqlCompiler.compileWhere(items);
                    clauses.push(`NOT (${compiledSubQueries.sql})`);
                    params.push(...compiledSubQueries.params);
                }
            } else {
                const field = MySqlCompiler.escapeIdentifier(entryKey);
                for (const [op, val] of Object.entries(
                    entryValue as FieldCondition,
                )) {
                    if (op === "_in") {
                        // Валидация: val должен быть массивом
                        if (!Array.isArray(val)) {
                            throw new Error(
                                `Оператор ${op} требует массив значений`,
                            );
                        }
                        // Проверяем, что массив не пустой
                        if (val.length === 0) {
                            clauses.push("0 = 1"); // или всегда false, или как-то иначе обработать
                            continue;
                        }
                        // Создаем ? для каждого элемента массива
                        const placeholders = Array(val.length)
                            .fill("?")
                            .join(", ");
                        clauses.push(`${field} IN (${placeholders})`);
                        params.push(...val); // добавляем все значения из массива
                    } else if (op === "_nin") {
                        // Валидация: val должен быть массивом
                        if (!Array.isArray(val)) {
                            throw new Error(
                                `Оператор ${op} требует массив значений`,
                            );
                        }
                        // Проверяем, что массив не пустой
                        if (val.length === 0) {
                            clauses.push("1 = 1"); // NOT IN [] обычно означает все строки
                            continue;
                        }
                        // Создаем ? для каждого элемента массива
                        const placeholders = Array(val.length)
                            .fill("?")
                            .join(", ");
                        clauses.push(`${field} NOT IN (${placeholders})`);
                        params.push(...val); // добавляем все значения из массива
                    } else if (op === "_null") {
                        clauses.push(`${field} IS NULL`);
                    } else if (op === "_not_null") {
                        clauses.push(`${field} IS NOT NULL`);
                    } else if (op === "_decimal_eq") {
                        const decimal = exactDecimalSchema.parse(val);
                        const scale = decimal.split('.')[1]?.length ?? 0;
                        clauses.push(`${field} = CAST(? AS DECIMAL(65,${scale}))`);
                        params.push(decimal);
                    } else if (op === "_contains") {
                        if (typeof val !== "string") {
                            throw new Error(
                                `Оператор ${op} требует строковое значение`,
                            );
                        }
                        const escapeVal = MySqlCompiler.escapeLikeText(val);
                        clauses.push(`${field} LIKE ? ESCAPE '!'`);
                        params.push(`%${escapeVal}%`);
                    } else if (op === "_starts_with") {
                        if (typeof val !== "string") {
                            throw new Error(
                                `Оператор ${op} требует строковое значение`,
                            );
                        }
                        const escapeVal = MySqlCompiler.escapeLikeText(val);
                        clauses.push(`${field} LIKE ? ESCAPE '!'`);
                        params.push(`${escapeVal}%`);
                    } else {
                        // Все остальные операторы: = != > >= < <= LIKE ILIKE
                        clauses.push(
                            `${field} ${comparisonOperators[op as ComparisonOperator]} ?`,
                        );
                        params.push(val);
                    }
                }
            }
        }

        return {
            sql: clauses.length > 0 ? clauses.join(" AND ") : "",
            params,
        };
    }

    // Проверка является ли ключ логическим оператором
    static isLogicalOperator(key: string): key is LogicalKey {
        return key === "_and" || key === "_or" || key === "_not";
    }

    // Сортировка
    static compileSort(sort?: SortClause[]): string {
        if (!sort || sort.length === 0) {
            return "";
        }
        let sql = "ORDER BY ";

        for (let i = 0; i <= sort.length - 1; i++) {
            const field = MySqlCompiler.escapeIdentifier(sort[i].field);
            const direction = sort[i].direction.toUpperCase() as "ASC" | "DESC";

            sql += `${field} ${direction}`;
            if (i !== sort.length - 1) {
                sql += ", ";
            }
        }

        return sql;
    }

    // Соединения
    static compileJoins(joins?: JoinClause[]): string {
        if (!joins || joins.length === 0) {
            return "";
        }

        let sql = "";

        for (let i = 0; i <= joins.length - 1; i++) {
            const join = joins[i];
            const table = MySqlCompiler.escapeIdentifier(join.table);
            const joinType = (join.type || "LEFT").toUpperCase();
            const aliasSql = join.alias
                ? ` AS ${MySqlCompiler.escapeIdentifier(join.alias)}`
                : "";
            const onConditions = Object.entries(join.on)
                .map(([leftCol, rightCol]) => {
                    return `${MySqlCompiler.escapeIdentifier(leftCol)} = ${MySqlCompiler.escapeIdentifier(rightCol)}`;
                })
                .join(" AND ");

            sql += ` ${joinType} JOIN ${table}${aliasSql} ON ${onConditions}`;
        }

        return sql;
    }

    // Создание
    static compileCreate(query: CreateQuery): CompiledQuery {
        const table = MySqlCompiler.escapeIdentifier(query.table);
        let sql = `INSERT INTO ${table}`;
        const params: unknown[] = [];
        const rows = Array.isArray(query.data) ? query.data : [query.data];

        const columns = Object.keys(rows[0]);
        const escapedColumns = columns
            .map((key) => MySqlCompiler.escapeIdentifier(key))
            .join(", ");
        sql += ` (${escapedColumns}) VALUES `;

        for (const row of rows) {
            for (const col of columns) {
                params.push(row[col] !== undefined ? row[col] : null);
            }
        }

        const rowPlaceholder = `(${Array(columns.length).fill("?").join(", ")})`;
        const placeholders = Array(rows.length).fill(rowPlaceholder).join(", ");
        sql += placeholders;

        return {
            resultType: "command",
            sql,
            params,
        };
    }

    // Обновление
    static compileUpdate(query: UpdateQuery): CompiledQuery {
        let sql = "";
        const params: unknown[] = [];
        const table = MySqlCompiler.escapeIdentifier(query.table);
        sql += `UPDATE ${table} SET `;

        const setColumns = Object.entries(query.data)
            .map(([key, value]) => {
                params.push(value);
                return `${MySqlCompiler.escapeIdentifier(key)} = ?`;
            })
            .join(", ");

        sql += setColumns;

        const whereResult = MySqlCompiler.compileWhere(query.where);
        if (whereResult.sql) {
            sql += ` WHERE ${whereResult.sql}`;
            params.push(...whereResult.params);
        }

        return {
            resultType: "command",
            sql,
            params,
        };
    }

    // Удаление
    static compileDelete(query: DeleteQuery): CompiledQuery {
        let sql = "";
        const params: unknown[] = [];
        const table = MySqlCompiler.escapeIdentifier(query.table);

        sql += `DELETE FROM ${table}`;

        const whereResult = MySqlCompiler.compileWhere(query.where);
        if (whereResult.sql) {
            sql += ` WHERE ${whereResult.sql}`;
            params.push(...whereResult.params);
        }

        return {
            resultType: "command",
            sql,
            params,
        };
    }
}
