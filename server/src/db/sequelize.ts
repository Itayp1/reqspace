import { Sequelize, Options } from 'sequelize';
import { DbConfig } from './dbConfig';

let _sequelize: Sequelize | null = null;

export function getSequelize(): Sequelize {
  if (!_sequelize) throw new Error('Sequelize not initialized. Call initSequelize() first.');
  return _sequelize;
}

/** Postgres/MySQL pool: Sequelize's default of 5 connections caps a pod at 5 concurrent queries. DB_POOL_MAX sets it (default 20). */
function poolOptions(): Options['pool'] {
  const max = Number.parseInt(process.env.DB_POOL_MAX || '', 10);
  return { max: max > 0 ? max : 20, acquire: 30000 };
}

export function initSequelize(config: DbConfig): Sequelize {
  if (config.type === 'sqlite') {
    _sequelize = new Sequelize({
      dialect: 'sqlite',
      storage: config.storagePath,
      logging: false,
      // R-CONC: wait for the write lock instead of failing with SQLITE_BUSY.
      retry: { max: 5, match: [/SQLITE_BUSY/, /database is locked/] },
    });
    // Sequelize's sqlite connection manager never runs the afterConnect hook, so set the PRAGMAs on every connection
    // it creates (transactions get their own): wait for the write lock instead of SQLITE_BUSY, and for a file
    // database use WAL (readers don't block the writer) with synchronous=NORMAL (no fsync on every commit).
    const cm: any = _sequelize.connectionManager;
    const getConnection = cm.getConnection.bind(cm);
    const configured = new WeakSet<object>();
    const isFile = !!config.storagePath && config.storagePath !== ':memory:' && !config.storagePath.startsWith('file::memory:');
    cm.getConnection = async (opts: any) => {
      const conn = await getConnection(opts);
      conn.configure('busyTimeout', 10000);
      if (isFile && !configured.has(conn)) {
        configured.add(conn);
        await new Promise<void>((resolve, reject) =>
          conn.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA journal_size_limit=67108864;', (err: Error | null) => (err ? reject(err) : resolve())));
      }
      return conn;
    };
    // Waiting for the write lock parks a libuv thread (4 by default) per waiting connection; with enough concurrent
    // write transactions every thread sleeps and the lock holder can never run its next statement. So run managed
    // (callback) transactions one at a time in this process.
    const transaction = _sequelize.transaction.bind(_sequelize) as (...a: any[]) => Promise<any>;
    let queue: Promise<unknown> = Promise.resolve();
    (_sequelize as any).transaction = (...args: any[]) => {
      const cb = args.find((a) => typeof a === 'function');
      if (!cb || args.some((a) => a && typeof a === 'object' && a.transaction)) return transaction(...args);
      const run = queue.then(() => transaction(...args));
      queue = run.catch(() => {});
      return run;
    };
    return _sequelize;
  }

  const dialectMap: Record<string, Options['dialect']> = {
    mysql: 'mysql',
    postgres: 'postgres',
    mssql: 'mssql',
  };

  const dialect = dialectMap[config.type];
  if (!dialect) throw new Error(`Unsupported DB type: ${config.type}`);

  if (config.connectionString) {
    // Sequelize knows SQL Server only as mssql://.
    _sequelize = new Sequelize(config.connectionString.replace(/^sqlserver:/i, 'mssql:'), {
      dialect,
      logging: false,
      pool: poolOptions(),
      dialectOptions: config.type === 'mssql'
        ? { options: { encrypt: false, trustServerCertificate: true } }
        : {},
    });
  } else {
    _sequelize = new Sequelize(
      config.database!,
      config.username!,
      config.password || undefined,
      {
        dialect,
        host: config.host,
        port: config.port,
        logging: false,
        pool: poolOptions(),
        dialectOptions: config.type === 'mssql'
          ? { options: { encrypt: false, trustServerCertificate: true } }
          : {},
      }
    );
  }

  if (config.type === 'mssql') {
    // The migrations add a column and accept "already exists"; SQL Server words that error differently, so skip it here.
    const qi = _sequelize.getQueryInterface();
    const addColumn = qi.addColumn.bind(qi) as (...a: any[]) => Promise<void>;
    (qi as any).addColumn = async (table: any, column: string, ...rest: any[]) => {
      if (!(column in (await qi.describeTable(table)))) await addColumn(table, column, ...rest);
    };
  }

  return _sequelize;
}
