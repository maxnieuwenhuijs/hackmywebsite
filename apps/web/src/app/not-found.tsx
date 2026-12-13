import type { Metadata } from "next";
import Link from "next/link";
import { Icon } from "@/components/icon";
import { SiteHeader } from "@/components/site-header";
import { getLocale, getT } from "@/i18n/server";
import { hrefFor } from "@/lib/page-languages";
import { SITE_NAME } from "@/lib/site";
import { BTN_PRIMARY } from "@/lib/ui";

/** The tab says what the page says, not the headline of the homepage. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: `${t("notFound.title").replace(/[.。।]$/u, "")} | ${SITE_NAME}` };
}

/** An address that leads nowhere, or to something this visitor may not see. */
export default async function NotFound() {
  const t = await getT();
  return (
    <main>
      <SiteHeader />
      <div className="mx-auto flex min-h-[80vh] max-w-md flex-col items-start justify-center px-6 py-20">
        <p className="font-mono text-sm text-slate-500">404</p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-slate-900">{t("notFound.title")}</h1>
        <Link className={`${BTN_PRIMARY} mt-6 px-4 py-2.5 text-sm`} href={hrefFor(await getLocale(), "/")}>
          {t("login.backToSite")}
          <Icon name="arrow_forward" size={16} className="rtl:rotate-180" />
        </Link>
      </div>
    </main>
  );
}
