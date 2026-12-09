/**
 * D1 instrumentation for round-trip budget tests.
 *
 * D1 latency is dominated by the number of requests, not SQL execution. This
 * wrapper counts D1 calls (`requests`), SQL statements (including statements
 * inside `batch()`), rows read/written, and wall time.
 *
 * Usage:
 *
 *   const { db, metrics } = instrumentDb(env.DB);
 *   const response = await app.request(path, init, { ...env, DB: db });
 *   expect(metrics.requests).toBeLessThanOrEqual(5);
 */

export interface DbMetrics {
  /** D1 round trips (a batch counts once). */
  requests: number;
  /** SQL statements, including each statement inside a batch. */
  statements: number;
  durationMs: number;
  rowsRead: number;
  rowsWritten: number;
  /** Normalized SQL → execution count. */
  sql: Map<string, number>;
  reset(): void;
}

interface D1ResultWithMeta {
  meta?: {
    rows_read?: number;
    rows_written?: number;
  };
}

const EXEC_METHODS = new Set(["all", "run", "first", "raw"]);

export function instrumentDb(db: D1Database): {
  db: D1Database;
  metrics: DbMetrics;
} {
  const sqlByStatement = new WeakMap<object, string>();
  const metrics: DbMetrics = {
    requests: 0,
    statements: 0,
    durationMs: 0,
    rowsRead: 0,
    rowsWritten: 0,
    sql: new Map(),
    reset() {
      this.requests = 0;
      this.statements = 0;
      this.durationMs = 0;
      this.rowsRead = 0;
      this.rowsWritten = 0;
      this.sql.clear();
    },
  };

  const recordMeta = (result: unknown): void => {
    if (typeof result !== "object" || result == null) return;
    const meta = (result as D1ResultWithMeta).meta;
    if (meta == null) return;
    metrics.rowsRead += meta.rows_read ?? 0;
    metrics.rowsWritten += meta.rows_written ?? 0;
  };

  const recordSql = (sql: string): void => {
    metrics.sql.set(sql, (metrics.sql.get(sql) ?? 0) + 1);
  };

  const wrapStatement = (
    statement: D1PreparedStatement,
    sql: string,
  ): D1PreparedStatement => {
    const proxy = new Proxy(statement, {
      get(target, property, receiver) {
        if (property === "bind") {
          return (...values: unknown[]) =>
            wrapStatement(
              target.bind(
                ...(values as Parameters<D1PreparedStatement["bind"]>),
              ),
              sql,
            );
        }
        if (typeof property === "string" && EXEC_METHODS.has(property)) {
          return async (...args: unknown[]) => {
            const started = performance.now();
            const result = await (
              target as unknown as Record<
                string,
                (...values: unknown[]) => Promise<unknown>
              >
            )[property]!(...args);
            metrics.requests += 1;
            metrics.statements += 1;
            metrics.durationMs += performance.now() - started;
            recordSql(sql);
            recordMeta(result);
            return result;
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    sqlByStatement.set(proxy, sql);
    return proxy;
  };

  const proxy = new Proxy(db, {
    get(target, property, receiver) {
      if (property === "prepare") {
        return (sql: string) => wrapStatement(target.prepare(sql), sql);
      }
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          const started = performance.now();
          const results = await target.batch(statements);
          metrics.requests += 1;
          metrics.statements += statements.length;
          metrics.durationMs += performance.now() - started;
          for (const statement of statements) {
            const sql = sqlByStatement.get(statement);
            if (sql != null) recordSql(sql);
          }
          for (const result of results) recordMeta(result);
          return results;
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  return { db: proxy, metrics };
}
