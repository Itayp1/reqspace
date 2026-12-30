import { Sequelize, TableHints, Transaction } from 'sequelize';

// What SQL Server says differently from SQLite, Postgres and MySQL, in one place.
export const isMssql = (sq: Sequelize): boolean => sq.getDialect() === 'mssql';

/** Creates the small lock table (migrations, nightly jobs) when it is missing. */
export async function createLockTable(sq: Sequelize, table: string): Promise<void> {
  const columns = '(id INTEGER PRIMARY KEY, locked_at BIGINT NOT NULL)';
  await sq.query(isMssql(sq)
    ? `IF OBJECT_ID(N'${table}', N'U') IS NULL CREATE TABLE ${table} ${columns}`
    : `CREATE TABLE IF NOT EXISTS ${table} ${columns}`);
}

/** A SELECT of the first `n` rows; `rest` is everything after the word SELECT. */
export const selectFirst = (sq: Sequelize, n: number, rest: string): string =>
  isMssql(sq) ? `SELECT TOP (${n}) ${rest}` : `SELECT ${rest} LIMIT ${n}`;

/** Find options that lock the row until the transaction ends. Sequelize drops `lock` on SQL Server and `tableHint` elsewhere. */
export const forUpdate = (transaction: Transaction) => ({ transaction, lock: transaction.LOCK.UPDATE, tableHint: TableHints.UPDLOCK });

/** Length of a text column (already quoted). */
export const textLength = (sq: Sequelize, column: string): string => (isMssql(sq) ? `DATALENGTH(${column}) / 2` : `LENGTH(${column})`);
