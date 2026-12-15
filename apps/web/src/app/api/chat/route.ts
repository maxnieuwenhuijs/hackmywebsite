import { getSessionUser } from "@/lib/authz";
import { answerChat, ownTestsQuery, type ChatCustomer } from "@/lib/chat-core";
import { chatFacts, packageNames } from "@/lib/chat-facts";
import { prisma } from "@/lib/db";
import { isDemoEmail } from "@/lib/demo-account-core";
import { packageName } from "@/lib/packages";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/chat
//   { locale, messages: [{ role: "user" | "assistant", content }, ...] }    the last message is the question
//
// Answers { text, mail }, or { error }: 429 "limit" (with Retry-After), 400 and 403 "invalid", 503 "unavailable".
// The rules, the limits and the call to DeepSeek are in src/lib/chat-core.ts.

/** The signed-in customer with their own latest tests: what was ordered, for which site and where it stands. */
async function customer(): Promise<ChatCustomer | null> {
  const user = await getSessionUser();
  if (!user) return null;
  const runs = await prisma.run.findMany(ownTestsQuery(user.id));
  return {
    id: isDemoEmail(user.email) ? null : user.id,
    tests: runs.map((run) => ({ package: packageName(run.tier), elite: run.premium, status: run.status, host: run.host, createdAt: run.createdAt })),
  };
}

export async function POST(request: Request) {
  return answerChat(request, { facts: chatFacts, names: packageNames, customer });
}
