// In-memory stand-in for Supabase with the behaviour that matters for sync:
// owner-only row security, primary keys, the folder foreign key, the 1000-row
// response cap, and anonymous answers (empty, no error) without a session.
type Row = Record<string, unknown> & { id: string; user_id: string };
type Result = { data: unknown; error: { message: string; code: string } | null };

export class FakeCloud {
  tables: Record<string, Map<string, Row>> = { study_sets: new Map(), folders: new Map() };
  sessionUser: string | null = null;
  serverRejectsSession = false;
  offline = false;
  /** Runs before each request, e.g. to change data in between. */
  hook: ((op: string, table: string) => void | Promise<void>) | null = null;
  /** Apply the next write but report a network failure. */
  loseNextAnswer = false;
  log: string[] = [];

  rows = (table = 'study_sets') => [...this.tables[table].values()];
  row = (id: string, table = 'study_sets') => this.tables[table].get(id);

  client = {
    auth: {
      getSession: async () => ({
        data: { session: this.sessionUser ? { user: { id: this.sessionUser } } : null },
      }),
      getUser: async () =>
        this.serverRejectsSession || !this.sessionUser
          ? { data: { user: null }, error: { message: 'invalid' } }
          : { data: { user: { id: this.sessionUser } }, error: null },
      signOut: async () => ({ error: null }),
    },
    from: (table: string) => new Query(this, table),
    rpc: async (name: string, args: { p_share_token: string }) => {
      if (this.offline) return { data: null, error: { message: 'Failed to fetch', code: '' } };
      const byToken = (t: string) => this.rows(t).filter((r) => r.share_token === args.p_share_token);
      const data = name === 'get_shared_set' ? byToken('study_sets') : byToken('folders');
      return { data: structuredClone(data), error: null };
    },
  };
}

class Query implements PromiseLike<Result> {
  private filters: ((r: Row) => boolean)[] = [];
  private op: 'select' | 'insert' | 'update' | 'delete' = 'select';
  private body: Record<string, unknown> = {};
  private window: [number, number] = [0, 999];
  private single = false;

  constructor(
    private cloud: FakeCloud,
    private table: string,
  ) {}

  select() { return this; }
  insert(body: Record<string, unknown>) { this.op = 'insert'; this.body = body; return this; }
  update(body: Record<string, unknown>) { this.op = 'update'; this.body = body; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(col: string, v: unknown) { this.filters.push((r) => r[col] === v); return this; }
  is(col: string, v: null) { this.filters.push((r) => (r[col] ?? null) === v); return this; }
  in(col: string, v: unknown[]) { this.filters.push((r) => v.includes(r[col])); return this; }
  order() { return this; }
  range(a: number, b: number) { this.window = [a, Math.min(b, a + 999)]; return this; }
  maybeSingle() { this.single = true; return this; }

  then<A, B>(ok?: ((r: Result) => A | PromiseLike<A>) | null, fail?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return this.run().then(ok, fail);
  }

  private async run(): Promise<Result> {
    const { cloud, table } = this;
    await cloud.hook?.(this.op, table);
    const networkError = { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } };
    if (cloud.offline) return networkError;
    cloud.log.push(`${this.op}:${table}`);
    const result = this.apply(cloud.tables[table]);
    if (this.op !== 'select' && cloud.loseNextAnswer) {
      cloud.loseNextAnswer = false;
      return networkError;
    }
    return structuredClone(result);
  }

  private apply(rows: Map<string, Row>): Result {
    const user = this.cloud.sessionUser;
    const folderExists = (id: unknown) => !id || this.cloud.tables.folders.has(id as string);
    if (this.op === 'insert') {
      const row = structuredClone(this.body) as Row;
      if (row.user_id !== user) return { data: null, error: { message: 'row-level security', code: '42501' } };
      if (rows.has(row.id)) return { data: null, error: { message: 'duplicate key', code: '23505' } };
      if (!folderExists(row.parent_folder_id)) return { data: null, error: { message: 'foreign key', code: '23503' } };
      rows.set(row.id, { share_token: null, ...row });
      return { data: null, error: null };
    }
    let mine = [...rows.values()].filter((r) => r.user_id === user && this.filters.every((f) => f(r)));
    if (this.op === 'update') {
      for (const r of mine) Object.assign(r, structuredClone(this.body));
      return { data: mine, error: null };
    }
    if (this.op === 'delete') {
      for (const r of mine) {
        rows.delete(r.id);
        for (const f of this.cloud.tables.folders.values()) if (f.parent_folder_id === r.id) f.parent_folder_id = null;
      }
      return { data: mine, error: null };
    }
    mine = mine.sort((a, b) => (a.id < b.id ? -1 : 1)).slice(this.window[0], this.window[1] + 1);
    return { data: this.single ? (mine[0] ?? null) : mine, error: null };
  }
}
