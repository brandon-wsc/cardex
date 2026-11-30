// ADR 0030: the query surface needs prepare/batch alone, so a request can be
// handed a D1DatabaseSession — the handle that lets D1 serve reads from a
// replica once read replication is enabled — while exec/dump/withSession stay
// on the primary-only D1Database surface.
export type Db = Pick<D1Database, "prepare" | "batch">;
