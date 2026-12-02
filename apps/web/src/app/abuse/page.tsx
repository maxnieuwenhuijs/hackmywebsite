import type { Metadata } from "next";
import Link from "next/link";
import { Icon } from "@/components/icon";
import { SiteHeader } from "@/components/site-header";
import { abuseEmail, abusePhone, isPublishableRange } from "@/lib/abuse-contact";
import { prisma } from "@/lib/db";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Seeing traffic from us? | hackmywebsite.ai",
  description:
    "hackmywebsite.ai only tests websites for owners who proved control of the domain. If our scanner shows up in your logs unexpectedly, report it here and we stop the run.",
  alternates: { canonical: "/abuse" },
};

const principles = [
  {
    icon: "verified_user",
    title: "Only with proof of ownership",
    text: "We assess a domain only after its owner has proven control: a DNS record, a file on the site, a meta tag, a code sent to a role mailbox at the domain, or a signed authorization. We check it again when the run starts and keep that record for every run.",
  },
  {
    icon: "speed",
    title: "No disruption",
    text: "Our rules for every assessment: no denial-of-service, no volume testing, and nothing that changes data without the owner's explicit consent.",
  },
  {
    icon: "lan",
    title: "One recognisable source",
    text: "Assessments are assigned to the addresses listed on this page, so you can recognise us, allowlist us or block us.",
  },
];

const include = [
  "The source IP address you saw",
  "The time, with the time zone",
  "The host or URL that was hit",
  "A log line or two, if you can share them",
];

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

  return (
    <main className="bg-white">
      <SiteHeader />

      <section className="border-b border-slate-200 pb-16 pt-32 sm:pt-36">
        <div className="mx-auto max-w-4xl px-6">
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">Abuse desk</p>
          <h1 className="mt-4 text-[clamp(1.9rem,4.6vw,3rem)] font-medium leading-[1.08] tracking-[-0.03em] text-slate-900">
            Seeing traffic from hackmywebsite.ai?
          </h1>
          <p className="mt-5 max-w-2xl text-base leading-7 text-slate-600">
            We test websites for their owners, at their request. If our scanner shows up in your logs and you did not
            expect it, tell us. We can order a run to stop at once, it then ends within about ten minutes, and we tell
            you under which authorization it ran.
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
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-slate-900">What to send us</h2>
            <ul className="mt-5 space-y-3">
              {include.map((item) => (
                <li key={item} className="flex gap-3 text-sm leading-6 text-slate-700">
                  <Icon name="check" size={18} className="mt-0.5 shrink-0 text-blue-700" />
                  {item}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-slate-900">What happens next</h2>
            <ol className="mt-5 space-y-4 text-sm leading-6 text-slate-700">
              <li className="flex gap-3">
                <span className="text-xs font-semibold leading-6 text-slate-400">01</span>
                We acknowledge your message. Our target is within one hour.
              </li>
              <li className="flex gap-3">
                <span className="text-xs font-semibold leading-6 text-slate-400">02</span>
                We stop the matching run, or hold it before it starts, while we look into it.
              </li>
              <li className="flex gap-3">
                <span className="text-xs font-semibold leading-6 text-slate-400">03</span>
                We reply with the authorization record for that host and the time window of the test, or we confirm
                that the traffic was not ours.
              </li>
            </ol>
          </div>
        </div>
      </section>

      <section className="border-b border-slate-200 bg-slate-50 py-16">
        <div className="mx-auto max-w-4xl px-6">
          <h2 className="text-xl font-semibold tracking-tight text-slate-900">How we work</h2>
          <div className="mt-8 grid gap-4 md:grid-cols-3">
            {principles.map((item) => (
              <div key={item.title} className="rounded-[2px] border border-slate-200 bg-white p-6">
                <span className="flex h-9 w-9 items-center justify-center rounded-[2px] bg-linear-to-br from-blue-600 to-blue-500 text-white">
                  <Icon name={item.icon} size={18} />
                </span>
                <h3 className="mt-5 text-base font-semibold text-slate-900">{item.title}</h3>
                <p className="mt-2 text-sm leading-6 text-slate-600">{item.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="border-b border-slate-200 py-16">
        <div className="mx-auto max-w-4xl px-6">
          <h2 className="text-xl font-semibold tracking-tight text-slate-900">Our scanner addresses</h2>
          {ranges.length ? (
            <>
              <p className="mt-4 max-w-2xl text-sm leading-6 text-slate-600">
                Assessment traffic comes from these ranges only. Did you order the test? Allowlist them in your firewall
                or WAF so the assessment is not cut short.
              </p>
              <div className="mt-6 overflow-hidden rounded-[2px] border border-slate-200">
                <div className="grid grid-cols-[1.2fr_1.4fr_0.6fr] border-b border-slate-200 bg-slate-50 px-5 py-3 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                  <span>Range</span>
                  <span>Reverse DNS</span>
                  <span>Region</span>
                </div>
                {ranges.map((range) => (
                  <div
                    key={range.cidr}
                    className="grid grid-cols-[1.2fr_1.4fr_0.6fr] border-b border-slate-100 px-5 py-3 text-sm text-slate-700 last:border-0"
                  >
                    <span className="font-medium text-slate-900">{range.cidr}</span>
                    <span>{range.ptr || "not set"}</span>
                    <span>{range.region}</span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="mt-4 max-w-2xl text-sm leading-6 text-slate-600">
              Our dedicated scanner range is published on this page before the first production assessment starts.
            </p>
          )}
        </div>
      </section>

      <section className="py-16">
        <div className="mx-auto flex max-w-4xl flex-col gap-6 px-6 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-slate-900">Did you order this assessment?</h2>
            <p className="mt-2 max-w-xl text-sm leading-6 text-slate-600">
              Follow the run live in the portal. You can see what the agents are doing and when the report is sealed.
            </p>
          </div>
          <Link className={`${BTN_SECONDARY} px-5 py-3 text-sm`} href="/login">
            Open the portal
            <Icon name="arrow_forward" size={18} />
          </Link>
        </div>
      </section>
    </main>
  );
}
