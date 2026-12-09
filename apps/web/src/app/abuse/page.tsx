import type { Metadata } from "next";
import Link from "next/link";
import { Icon } from "@/components/icon";
import { Reveal } from "@/components/reveal";
import { SiteHeader } from "@/components/site-header";
import { abuseEmail, abusePhone, isPublishableRange } from "@/lib/abuse-contact";
import { prisma } from "@/lib/db";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { getT } from "@/i18n/server";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("abuse");
  return { title: t("metaTitle"), description: t("metaDescription"), alternates: { canonical: "/abuse" } };
}

const principles = [
  { icon: "verified_user", key: "ownership" },
  { icon: "speed", key: "disruption" },
  { icon: "lan", key: "source" },
];

const include = ["ip", "time", "host", "log"];

async function publishedRanges() {
  try {
    const pools = await prisma.egressPool.findMany({
      where: { status: "ACTIVE" },
      orderBy: { cidr: "asc" },
      select: { cidr: true, ptr: true, region: true },
    });
    return pools.filter((pool) => isPublishableRange(pool.cidr));
  } catch {
    // This page must stay reachable for a third party even when the database is not.
    return [];
  }
}

export default async function AbusePage() {
  const ranges = await publishedRanges();
  const email = abuseEmail();
  const phone = abusePhone();
  const t = await getT("abuse");

  return (
    <main className="bg-white">
      <SiteHeader />

      <section className="border-b border-slate-200 pb-16 pt-32 sm:pt-36">
        <div className="mx-auto max-w-4xl px-6">
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("eyebrow")}</p>
          <h1 className="mt-4 text-[clamp(1.9rem,4.6vw,3rem)] font-medium leading-[1.08] tracking-[-0.03em] text-slate-900">
            {t("title")}
          </h1>
          <p className="mt-5 max-w-2xl text-base leading-7 text-slate-600">
            {t("intro")}
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-4">
            <a className={`${BTN_PRIMARY} px-5 py-3 text-sm`} href={`mailto:${email}?subject=Scan%20traffic%20report`}>
              <Icon name="mail" size={18} />
              {email}
            </a>
            {phone ? (
              <a className={`${BTN_SECONDARY} px-5 py-3 text-sm`} href={`tel:${phone.replace(/[^\d+]/g, "")}`}>
                <Icon name="call" size={18} />
                {phone}
              </a>
            ) : null}
          </div>
        </div>
      </section>

      <section className="border-b border-slate-200 py-16">
        <div className="mx-auto grid max-w-4xl gap-10 px-6 md:grid-cols-2">
          <Reveal>
            <h2 className="text-xl font-semibold tracking-tight text-slate-900">{t("whatToSend")}</h2>
            <ul className="mt-5 space-y-3">
              {include.map((item) => (
                <li key={item} className="flex gap-3 text-sm leading-6 text-slate-700">
                  <Icon name="check" size={18} className="mt-0.5 shrink-0 text-blue-700" />
                  {t(`include.${item}`)}
                </li>
              ))}
            </ul>
          </Reveal>
          <Reveal delay={80}>
            <h2 className="text-xl font-semibold tracking-tight text-slate-900">{t("whatNext")}</h2>
            <ol className="mt-5 space-y-4 text-sm leading-6 text-slate-700">
              <li className="flex gap-3">
                <span className="text-xs font-semibold leading-6 text-slate-400">01</span>
                {t("step1")}
              </li>
              <li className="flex gap-3">
                <span className="text-xs font-semibold leading-6 text-slate-400">02</span>
                {t("step2")}
              </li>
              <li className="flex gap-3">
                <span className="text-xs font-semibold leading-6 text-slate-400">03</span>
                {t("step3")}
              </li>
            </ol>
          </Reveal>
        </div>
      </section>

      <section className="border-b border-slate-200 bg-slate-50 py-16">
        <div className="mx-auto max-w-4xl px-6">
          <h2 className="text-xl font-semibold tracking-tight text-slate-900">{t("howWeWork")}</h2>
          <div className="mt-8 grid gap-4 md:grid-cols-3">
            {principles.map((item, index) => (
              <Reveal key={item.key} delay={index * 80}>
              <div className="card-lift h-full rounded-[2px] border border-slate-200 bg-white p-6">
                <span className="flex h-9 w-9 items-center justify-center rounded-[2px] bg-linear-to-br from-blue-600 to-blue-500 text-white">
                  <Icon name={item.icon} size={18} />
                </span>
                <h3 className="mt-5 text-base font-semibold text-slate-900">{t(`principles.${item.key}.title`)}</h3>
                <p className="mt-2 text-sm leading-6 text-slate-600">{t(`principles.${item.key}.text`)}</p>
              </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <section className="border-b border-slate-200 py-16">
        <div className="mx-auto max-w-4xl px-6">
          <Reveal>
          <h2 className="text-xl font-semibold tracking-tight text-slate-900">{t("addresses")}</h2>
          {ranges.length ? (
            <>
              <p className="mt-4 max-w-2xl text-sm leading-6 text-slate-600">
                {t("rangesIntro")}
              </p>
              <div className="mt-6 overflow-hidden rounded-[2px] border border-slate-200">
                <div className="grid grid-cols-[1.2fr_1.4fr_0.6fr] border-b border-slate-200 bg-slate-50 px-5 py-3 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                  <span>{t("range")}</span>
                  <span>{t("reverseDns")}</span>
                  <span>{t("region")}</span>
                </div>
                {ranges.map((range) => (
                  <div
                    key={range.cidr}
                    className="grid grid-cols-[1.2fr_1.4fr_0.6fr] border-b border-slate-100 px-5 py-3 text-sm text-slate-700 last:border-0"
                  >
                    <span className="font-medium text-slate-900">{range.cidr}</span>
                    <span>{range.ptr || t("notSet")}</span>
                    <span>{range.region}</span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="mt-4 max-w-2xl text-sm leading-6 text-slate-600">
              {t("noRanges")}
            </p>
          )}
          </Reveal>
        </div>
      </section>

      <section className="py-16">
        <div className="mx-auto flex max-w-4xl flex-col gap-6 px-6 sm:flex-row sm:items-center sm:justify-between">
          <Reveal>
            <h2 className="text-xl font-semibold tracking-tight text-slate-900">{t("ordered")}</h2>
            <p className="mt-2 max-w-xl text-sm leading-6 text-slate-600">
              {t("orderedText")}
            </p>
          </Reveal>
          <Reveal delay={80} className="flex">
          <Link className={`${BTN_SECONDARY} px-5 py-3 text-sm`} href="/login">
            {t("openPortal")}
            <Icon name="arrow_forward" size={18} />
          </Link>
          </Reveal>
        </div>
      </section>
    </main>
  );
}
