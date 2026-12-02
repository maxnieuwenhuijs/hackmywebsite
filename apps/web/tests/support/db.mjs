// Direct database access for tests: arranging state and asserting on rows.
// Bound to the hmw_test database only.

import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient } from "@prisma/client";
import { TEST, TEST_DB_NAME } from "./env.mjs";

const url = new URL(TEST.databaseUrl);
if (url.pathname !== `/${TEST_DB_NAME}`) {
  throw new Error(`Test database guard: expected ${TEST_DB_NAME}, got ${url.pathname}`);
}

export const prisma = new PrismaClient({
  adapter: new PrismaMariaDb({
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: TEST_DB_NAME,
    connectionLimit: 3,
  }),
});

/** Call from a top-level `after()` hook so the test process can exit. */
export async function disconnect() {
  await prisma.$disconnect();
}
