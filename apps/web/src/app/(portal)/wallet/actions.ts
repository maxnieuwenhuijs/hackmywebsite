"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireWriter } from "@/lib/authz";
import { notify } from "@/lib/notifications";
import { parseTopupAmount } from "@/lib/pricing";
import { checkRateLimit } from "@/lib/rate-limit";
import { createStripeTopup, paymentProvider } from "@/lib/stripe-payments";
import { topUpDev } from "@/lib/wallet";
import { getLocale } from "@/i18n/server";

export async function topUpAction(formData: FormData) {
  const user = await requireWriter();
  // An account whose deletion is scheduled takes no new money (S3a): staff decide what happens to what is there.
  if (user.status !== "ACTIVE") redirect("/wallet?error=deletion");
  const limit = checkRateLimit({ key: `topup:${user.id}`, limit: 10, windowMs: 10 * 60 * 1000 });
  if (!limit.allowed) redirect("/wallet?error=rate");

  const amount = parseTopupAmount({ amountCents: formData.get("amountCents"), amountEur: formData.get("amountEur") });
  if (!amount.ok) redirect(`/wallet?error=${amount.reason === "above-maximum" ? "max" : "amount"}`);

  const provider = paymentProvider();
  if (provider === "stripe") {
    let checkoutUrl: string | null = null;
    try {
      checkoutUrl = await createStripeTopup({ userId: user.id, cents: amount.cents, locale: await getLocale() });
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
    key: "walletActionTopup",
    params: { amountCents: amount.cents },
    href: "/wallet",
    email: true,
  }).catch((error) => console.error("[wallet] top-up notice failed:", error instanceof Error ? error.message : error));
  revalidatePath("/wallet");
  revalidatePath("/dashboard");
  redirect("/wallet?topup=success");
}
