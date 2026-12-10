import type { Metadata } from "next";
import Link from "next/link";
import { Icon } from "@/components/icon";
import { FindingIcon } from "@/components/finding-icon";
import { Reveal } from "@/components/reveal";
import { SiteHeader } from "@/components/site-header";
import {
  SAMPLE_FINDINGS,
  SAMPLE_HELD_UP,
  SAMPLE_LIMITS,
  SAMPLE_META,
  SAMPLE_PLAN,
  SAMPLE_PROOF,
  SAMPLE_VERDICT,
  SEVERITY_CHIP,
  SEVERITY_STYLE,
  severityCounts,
  type SampleFinding,
} from "@/lib/sample-report";
import { leaveAddressWithoutText } from "@/i18n/page";
import { getI18n, getLocale, getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { pageAlternates } from "@/lib/page-languages";

const fid = (id: string) => id.replace("-", "");

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("sampleReport");
  return { title: t("metaTitle"), description: t("metaDescription"), alternates: pageAlternates(await getLocale(), "/sample-report") };
}

function SeverityBadge({ finding, t }: { finding: SampleFinding; t: Translate }) {
  const style = SEVERITY_STYLE[finding.severity];
  return (
    <span className={SEVERITY_CHIP}>
      <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} />
      {t(`severity.${finding.severity}`)}
    </span>
  );
}

function SectionTitle({ label, title, lead }: { label: string; title: string; lead?: string }) {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">{label}</p>
      <h2 className="mt-3 text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">{title}</h2>
      {lead ? <p className="mt-4 max-w-2xl text-base leading-7 text-slate-600">{lead}</p> : null}
    </div>
  );
}

export default async function SampleReportPage() {
  await leaveAddressWithoutText("/sample-report");
  const { t, f } = await getI18n("sampleReport");
  const counts = severityCounts();
  const total = SAMPLE_FINDINGS.length;

  return (
    <main className="bg-white">
      <SiteHeader />

      <section className="border-b border-slate-200 pb-16 pt-32 sm:pt-36">
        <div className="mx-auto max-w-4xl px-6">
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("eyebrow")}</p>
          <h1 className="mt-4 text-[clamp(1.9rem,4.6vw,3rem)] font-medium leading-[1.08] tracking-[-0.03em] text-slate-900">
            {t("title", { target: SAMPLE_META.target })}
          </h1>
          <p className="mt-4 max-w-2xl text-base leading-7 text-slate-500">{t("data.meta.targetNote")}</p>

          <Reveal delay={60}>
          <dl className="mt-10 grid grid-cols-2 gap-px overflow-hidden rounded-[2px] border border-slate-200 bg-slate-200 sm:grid-cols-4">
            {[
              [t("date"), t("data.meta.date")],
              [t("findingsLabel"), f.number(SAMPLE_FINDINGS.length)],
              [t("agents"), f.number(SAMPLE_META.agents)],
              [t("agentSteps"), f.number(SAMPLE_META.steps)],
            ].map(([label, value]) => (
              <div key={label} className="bg-white px-5 py-4">
                <dt className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">{label}</dt>
                <dd className="mt-1 text-sm font-medium text-slate-900">{value}</dd>
              </div>
            ))}
          </dl>
          </Reveal>

          <Reveal delay={120}>
          <div className="mt-6 flex gap-3 rounded-[2px] border border-blue-200 bg-blue-50/60 p-4 text-sm leading-6 text-slate-700">
            <Icon name="info" size={20} className="mt-0.5 shrink-0 text-blue-700" />
            <p>
              {t("disclaimer")}
            </p>
          </div>
          </Reveal>
        </div>
      </section>

      <section className="border-b border-slate-200 py-16">
        <div className="mx-auto max-w-4xl px-6">
          <Reveal>
          <div className="card-lift rounded-[2px] border border-slate-200 bg-white p-7 sm:p-9">
            <span className={SEVERITY_CHIP}>
              <span className={`h-1.5 w-1.5 rounded-full ${SEVERITY_STYLE.critical.dot}`} />
              {t("verdict")}
            </span>
            <h2 className="mt-5 text-2xl font-semibold tracking-tight text-slate-900">{t("data.verdict.title")}</h2>
            <p className="mt-3 max-w-2xl text-base leading-7 text-slate-600">{t("data.verdict.lede")}</p>

            <div className="mt-8">
              <div className="flex h-2.5 overflow-hidden rounded-[2px] bg-slate-100">
                {counts.map(({ severity, count }) =>
                  count ? (
                    <span
                      key={severity}
                      className={SEVERITY_STYLE[severity].dot}
                      style={{ width: `${(count / total) * 100}%` }}
                    />
                  ) : null,
                )}
              </div>
              <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm text-slate-600">
                {counts.map(({ severity, count }) => (
                  <li key={severity} className="flex items-center gap-2">
                    <span className={`h-2 w-2 rounded-full ${SEVERITY_STYLE[severity].dot}`} />
                    <span className="font-medium text-slate-900">{count}</span> {t(`severity.${severity}`)}
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-xs leading-5 text-slate-400">
                {t("rawNote", { raw: SAMPLE_META.rawFindings, total })}
              </p>
            </div>

            <div className="mt-8 rounded-[2px] bg-slate-50 p-5">
              <p className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Icon name="flag" size={18} className="text-blue-700" />
                {t("data.verdict.nextTitle")}
              </p>
              <p className="mt-2 text-sm leading-6 text-slate-600">{t("data.verdict.nextText")}</p>
            </div>
          </div>
          </Reveal>
        </div>
      </section>

      <section className="border-b border-slate-200 py-16 sm:py-20">
        <div className="mx-auto max-w-4xl px-6">
          <Reveal>
          <SectionTitle
            label={t("findingsLabel")}
            title={t("findingsTitle")}
            lead={t("findingsLead")}
          />
          </Reveal>
          <div className="mt-10 space-y-3">
            {SAMPLE_FINDINGS.map((finding, index) => (
              <Reveal key={finding.id} delay={(index % 3) * 60}>
              <details
                open={index === 0}
                className="card-lift group rounded-[2px] border border-slate-200 bg-white open:border-slate-300 open:shadow-[0_18px_40px_-34px_rgba(15,23,42,0.6)]"
              >
                <summary className="flex cursor-pointer list-none items-start gap-4 p-5 [&::-webkit-details-marker]:hidden">
                  <span className="mt-0.5 font-mono text-[10px] text-slate-400">{finding.id}</span>
                  <FindingIcon title={finding.title} endpoint={finding.where} />
                  <span className="flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <SeverityBadge finding={finding} t={t} />
                      <span
                        className={`text-xs font-semibold uppercase tracking-[0.06em] ${
                          finding.status === "confirmed" ? "text-emerald-700" : "text-slate-400"
                        }`}
                      >
                        {t(`status.${finding.status}`)}
                      </span>
                    </span>
                    <span className="mt-2 block text-base font-medium text-slate-900">{t(`data.findings.${fid(finding.id)}.title`)}</span>
                    <span className="mt-1 block font-mono text-[11px] text-slate-400">{t(`data.findings.${fid(finding.id)}.where`)}</span>
                  </span>
                  <Icon
                    name="add"
                    size={20}
                    className="mt-1 text-slate-400 transition-transform group-open:rotate-45"
                  />
                </summary>
                <div className="grid gap-5 border-t border-slate-100 px-5 pb-6 pt-5 text-sm leading-6 sm:grid-cols-3">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">{t("whatWeSaw")}</p>
                    <p className="mt-2 text-slate-700">{t(`data.findings.${fid(finding.id)}.seen`)}</p>
                  </div>
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">{t("whyItMatters")}</p>
                    <p className="mt-2 text-slate-700">{finding.risk ? t(`data.findings.${fid(finding.id)}.risk`) : t("defaultRisk")}</p>
                  </div>
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("howToFix")}</p>
                    <p className="mt-2 text-slate-700">{t(`data.findings.${fid(finding.id)}.fix`)}</p>
                  </div>
                  {finding.id === SAMPLE_PROOF.findingId ? (
                    <div className="sm:col-span-3">
                      <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">
                        {t("proof")}
                      </p>
                      <div className="mt-2 grid gap-3 sm:grid-cols-2">
                        <pre className="overflow-x-auto rounded-[2px] bg-slate-900 p-4 font-mono text-[11px] leading-6 text-slate-200">
                          {SAMPLE_PROOF.request}
                        </pre>
                        <pre className="overflow-x-auto rounded-[2px] bg-slate-50 p-4 font-mono text-[11px] leading-6 text-slate-700">
                          {SAMPLE_PROOF.response}
                        </pre>
                      </div>
                    </div>
                  ) : null}
                </div>
              </details>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <section className="border-b border-slate-200 bg-slate-50 py-16 sm:py-20">
        <div className="mx-auto max-w-4xl px-6">
          <Reveal>
          <SectionTitle
            label={t("planLabel")}
            title={t("planTitle")}
            lead={t("planLead")}
          />
          </Reveal>
          <div className="mt-10 grid gap-6 md:grid-cols-3">
            {SAMPLE_PLAN.map((column, columnIndex) => (
              <Reveal key={column.when} delay={columnIndex * 80}>
              <div className="card-lift h-full rounded-[2px] border border-slate-200 bg-white p-6">
                <h3 className="text-base font-semibold text-slate-900">{t(`data.plan.${columnIndex}.when`)}</h3>
                <ol className="mt-4 space-y-3">
                  {column.items.map((item, index) => (
                    <li key={item.title} className="flex gap-3 text-sm leading-6 text-slate-700">
                      <span className="font-mono text-[10px] leading-6 text-slate-400">0{index + 1}</span>
                      <span className="flex-1">
                        {t(`data.plan.${columnIndex}.items.${index}`)}
                        {item.effort ? (
                          <span className="block text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">
                            {t(`effort.${item.effort}`)}
                          </span>
                        ) : null}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <section className="border-b border-slate-200 py-16 sm:py-20">
        <div className="mx-auto max-w-4xl px-6">
          <Reveal>
          <SectionTitle
            label={t("heldLabel")}
            title={t("heldTitle")}
            lead={t("heldLead")}
          />
          </Reveal>
          <ul className="mt-10 grid gap-3 sm:grid-cols-2">
            {SAMPLE_HELD_UP.map((item, index) => (
              <Reveal as="li" key={item.title} delay={(index % 2) * 60}>
              <div className="card-lift flex h-full gap-3 rounded-[2px] border border-slate-200 bg-white p-4">
                <Icon name="check_circle" size={20} className="mt-0.5 shrink-0 text-emerald-600" />
                <span>
                  <span className="block text-sm font-medium text-slate-900">{t(`data.heldUp.${index}.title`)}</span>
                  <span className="mt-1 block font-mono text-[11px] text-slate-400">{t(`data.heldUp.${index}.proof`)}</span>
                </span>
              </div>
              </Reveal>
            ))}
          </ul>
        </div>
      </section>

      <section className="border-b border-slate-200 py-16">
        <div className="mx-auto max-w-4xl px-6">
          <Reveal>
            <SectionTitle label={t("limitsLabel")} title={t("limitsTitle")} />
          </Reveal>
          <ul className="mt-8 grid gap-6 sm:grid-cols-3">
            {SAMPLE_LIMITS.map((item, index) => (
              <Reveal as="li" key={item.title} delay={index * 80}>
                <p className="text-sm font-semibold text-slate-900">{t(`data.limits.${index}.title`)}</p>
                <p className="mt-2 text-sm leading-6 text-slate-600">{t(`data.limits.${index}.text`)}</p>
              </Reveal>
            ))}
          </ul>
        </div>
      </section>

      <section className="bg-slate-900 py-20 text-white">
        <div className="mx-auto flex max-w-4xl flex-col gap-8 px-6 sm:flex-row sm:items-end sm:justify-between">
          <Reveal>
            <h2 className="max-w-lg text-3xl font-semibold tracking-tight">{t("ctaTitle")}</h2>
            <p className="mt-4 max-w-md text-base leading-7 text-slate-400">
              {t("ctaText")}
            </p>
          </Reveal>
          <Reveal delay={80} className="flex">
          <Link
            className="rounded-[2px] bg-linear-to-r from-white to-blue-100 px-6 py-3.5 text-sm font-medium text-slate-900 hover:to-blue-200"
            href="/start"
          >
            {t("ctaButton")}
          </Link>
          </Reveal>
        </div>
      </section>
    </main>
  );
}
