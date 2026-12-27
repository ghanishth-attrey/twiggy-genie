interface Failure extends Error {
  /**
   * Set when a database query failed. The message then contains every value that was sent, like emails, addresses and
   * hashes.
   */
  query?: string;
  cause?: { message?: string; code?: string };
}

/** Logs what broke but never whose data it was, because more people can read a log than the database. */
export function report(what: string, error: unknown) {
  const { message, stack = '', query, cause } = (error ?? {}) as Failure;
  if (query === undefined) return console.error(`${what} failed:`, stack || message || error);
  const where = stack.split('\n').filter(line => /^\s+at /.test(line) && !line.includes('node_modules'));
  console.error(
    [`${what} failed: ${cause?.message} (${cause?.code ?? 'no code'})`, `    in ${query}`, ...where].join('\n'),
  );
}
