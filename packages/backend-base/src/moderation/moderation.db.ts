import type { db } from "../shared/shared.plugin";

export type Conn = ReturnType<db["getOrCreateConnection"]>;
