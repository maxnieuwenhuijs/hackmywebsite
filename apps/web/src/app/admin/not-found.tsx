import Link from "next/link";
import { BTN_SECONDARY } from "@/lib/ui";
import { getT } from "@/i18n/server";

// For staff who follow a link to a customer, range or ticket that no longer exists.
// A customer who tries /admin never gets this far: they receive the site's plain 404.

export default async function AdminNotFound() {
  const t = await getT("admin.notFound");
  return (
    <div className="rounded-[2px] border border-slate-200 bg-white px-6 py-12 text-center">
      <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{t("eyebrow")}</p>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight text-slate-900">{t("title")}</h1>
      <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-slate-600">{t("text")}</p>
      <div className="mt-6 flex justify-center">
        <Link href="/admin" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
          {t("back")}
        </Link>
      </div>
    </div>
  );
}
