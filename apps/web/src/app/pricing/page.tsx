import { redirect } from "next/navigation";
import { getLocale } from "@/i18n/server";
import { hrefFor } from "@/lib/page-languages";

// The pricing section of the homepage, at the address of the visitor's language.
export default async function PricingPage() {
  redirect(hrefFor(await getLocale(), "/#pricing"));
}
