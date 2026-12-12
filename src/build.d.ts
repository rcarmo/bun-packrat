declare const PACKRAT_COMPILED: boolean | undefined;

declare module '*.sql' {
  const sql: string;
  export default sql;
}
