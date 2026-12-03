"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/authz";
import { notify } from "@/lib/notifications";
import { formatUsd, parseTopupAmount } from "@/lib/pricing";
import { checkRateLimit } from "@/lib/rate-limit";
import { createStripeTopup, paymentProvider } from "@/lib/stripe-payments";
import { topUpDev } from "@/lib/wallet";

export async function topUpAction(formData: FormData) {
  const user = await requireUser();
  // An account whose deletion is scheduled takes no new money (S3a): staff decide what happens to what is there.
  if (user.status !== "ACTIVE") redirect("/wallet?error=deletion");
  const limit = checkRateLimit({ key: `topup:${user.id}`, limit: 10, windowMs: 10 * 60 * 1000 });
  if (!limit.allowed) redirect("/wallet?error=rate");

  const amount = parseTopupAmount({ amountCents: formData.get("amountCents"), amountUsd: formData.get("amountUsd") });
  if (!amount.ok) redirect(`/wallet?error=${amount.reason === "above-maximum" ? "max" : "amount"}`);

  const provider = paymentProvider();
  if (provider === "stripe") {
    let checkoutUrl: string | null = null;
    try {
      checkoutUrl = await createStripeTopup({ userId: user.id, cents: amount.cents });
    } catch (error) {
      console.error("[wallet] checkout could not be started:", error instanceof Error ? error.message : error);
    }
    redirect(checkoutUrl ?? "/wallet?error=checkout");
  }
  if (provider !== "dev") redirect("/wallet?error=payments");

  // Local payment provider: no money involved, the credit is added at once.
  await topUpDev(user.id, amount.cents);
  await notify({
    userId: user.id,
    kind: "topup",
    title: "Balance added",
    body: `${formatUsd(amount.cents)} was added to your balance. Unused credit expires after 42 days.`,
    href: "/wallet",
    email: true,
  }).catch((error) => console.error("[wallet] top-up notice failed:", error instanceof Error ? error.message : error));
  revalidatePath("/wallet");
  revalidatePath("/dashboard");
  redirect("/wallet?topup=success");
}
