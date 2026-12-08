// SQLite enters the clip code only through this interface, which the host
// passes in (src/clips-host.ts hands it src/store/driver.ts's Driver). Keeping
// it here is what lets the clip code move to a second host unchanged.

export type ClipsSqlValue = string | number | null;

export interface ClipsDb {
  exec(sql: string): void;
  run(sql: string, ...params: ClipsSqlValue[]): { changes: number };
  all<T = Record<string, unknown>>(sql: string, ...params: ClipsSqlValue[]): T[];
  get<T = Record<string, unknown>>(sql: string, ...params: ClipsSqlValue[]): T | undefined;
  close(): void;
}

/** Opens (creating when absent) the database file at `file`. */
export type OpenClipsDb = (file: string) => ClipsDb;
