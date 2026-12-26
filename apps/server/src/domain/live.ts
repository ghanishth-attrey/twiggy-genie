/** Tells open pages that something about a user changed. In memory, which is enough for the one server we run. */
export class Live {
  #listeners = new Map<string, Set<() => void>>();
  /** True once the server is stopping. Every page then has to leave. */
  closed = false;
  close() {
    this.closed = true;
    for (const userId of this.#listeners.keys()) this.changed(userId);
  }
  on(userId: string, listener: () => void): () => void {
    const set = this.#listeners.get(userId) ?? new Set();
    this.#listeners.set(userId, set.add(listener));
    return () => {
      set.delete(listener);
      if (!set.size && this.#listeners.get(userId) === set) this.#listeners.delete(userId);
    };
  }
  changed(userId: string) {
    for (const listener of this.#listeners.get(userId) ?? []) listener();
  }
}
