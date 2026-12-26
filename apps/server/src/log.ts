interface Failure extends Error {
  /** Set when a database query failed. The message then holds every value that was sent: emails, addresses, hashes. */
  query?: string;
  cause?: { message?: string; code?: string };
}

/** Writes down what broke, never whose it was. A log is read by more people than the database is. */
export function report(what: string, error: unknown) {
  const { message, stack = '', query, cause } = (error ?? {}) as Failure;
  if (query === undefined) return console.error(`${what} failed:`, stack || message || error);
  const where = stack.split('\n').filter(line => /^\s+at /.test(line) && !line.includes('node_modules'));
  console.error(
    [`${what} failed: ${cause?.message} (${cause?.code ?? 'no code'})`, `    in ${query}`, ...where].join('\n'),
  );
}
