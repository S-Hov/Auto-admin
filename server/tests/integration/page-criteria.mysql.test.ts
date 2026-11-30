import { expect, it } from 'vitest';
import type { RowDataPacket } from 'mysql2';
import { MySqlCompiler } from '../../src/core/query-engine/providers/mysql/mysql-query.compiler';

const integrationTest = process.env.Auto_Admin__RUN_MYSQL_TESTS === '1' ? it : it.skip;

integrationTest('matches only the exact BIGINT and DECIMAL and preserves literal LIKE input on MySQL', async () => {
    const host = process.env.Auto_Admin__TEST_DB_HOST;
    const user = process.env.Auto_Admin__TEST_DB_USERNAME;
    if (!host || !user) throw new Error('Dedicated MySQL test credentials are missing');
    const mysql = await import('mysql2/promise');
    const connection = await mysql.createConnection({
        host, user, password: process.env.Auto_Admin__TEST_DB_PASSWORD ?? '',
        port: Number(process.env.Auto_Admin__TEST_DB_PORT ?? 3306),
    });
    try {
        const rowsSql = `SELECT CAST('9007199254740993' AS SIGNED) AS id,
            CAST('9007199254740993.0000000001' AS DECIMAL(30,10)) AS amount, 'A%B_C!' AS label
            UNION ALL SELECT CAST('9007199254740992' AS SIGNED),
            CAST('9007199254740993.0000000002' AS DECIMAL(30,10)), 'AXBYC!'`;
        for (const condition of [
            { id: { _decimal_eq: '9007199254740993' } },
            { amount: { _decimal_eq: '9007199254740993.0000000001' } },
            { label: { _contains: 'A%B_C!' } },
        ]) {
            const where = MySqlCompiler.compileWhere(condition);
            const [rows] = await connection.execute<RowDataPacket[]>(
                `SELECT CAST(COUNT(*) AS CHAR) AS count, CAST(SUM(amount) AS CHAR) AS amount FROM (${rowsSql}) records WHERE ${where.sql}`,
                where.params,
            );
            expect(rows).toEqual([{ count: '1', amount: '9007199254740993.0000000001' }]);
        }
    } finally {
        await connection.end();
    }
});
