import type { ReactNode } from "react";
import Link from "next/link";
import { Icon } from "@/components/icon";
import { FindingIcon } from "@/components/finding-icon";
import { Reveal } from "@/components/reveal";
import { SiteHeader } from "@/components/site-header";
import { ASSESSMENT_TIERS, durationBand } from "@/lib/assessments";
import { ON_REQUEST, PACKAGES, RETEST_DAYS, formatPrice, packagePriceCents, priceLabel } from "@/lib/packages";
import type { PackageTier } from "@/lib/packages";
import { SwarmRoles } from "@/components/swarm-roles";
import {
  SAMPLE_FINDINGS,
  SAMPLE_META,
  SAMPLE_VERDICT,
  SEVERITY_CHIP,
  SEVERITY_STYLE,
  severityCounts,
} from "@/lib/sample-report";

const promises = [
  {
    icon: "handshake",
    title: "Permission first",
    text: "We only run against domains you prove are yours, and we check again the moment the run starts.",
  },
  {
    icon: "build",
    title: "Fix, not fear",
    text: "Every finding comes with what it means for you in plain language and the steps to close it, in order of urgency.",
  },
  {
    icon: "lock",
    title: "Yours alone",
    text: "The finished report is sealed to your key and only your passphrase opens it. Staff and support can download nothing but ciphertext.",
  },
];

const steps = [
  {
    icon: "verified_user",
    title: "Prove it is yours",
    text: "Add a DNS record, place a file or a meta tag, confirm through a role mailbox at your domain, or send a signed authorization. We only test what you control.",
  },
  {
    icon: "payments",
    title: "Pick a package",
    text: "Quick scan, Pentest or Deep, each at one fixed price. Top up your balance and start tests from it, or pay per test at checkout.",
  },
  {
    icon: "hub",
    title: "Agents run",
    text: "Specialist agents map your site, probe it and prove what they find on one shared board. A test never costs more than its price.",
  },
  {
    icon: "lock",
    title: "Seal it",
    text: "The finished report is encrypted to your key and a 48-hour code arrives by email. Once it is sealed, only you can open it.",
  },
];

// The names match the domains page (METHOD_NAMES in src/lib/verification.ts).
const ownership = [
  ["dns", "DNS record", "A TXT value at _hackmywebsite on your domain."],
  ["description", "File on the site", "A small text file under /.well-known/."],
  ["code", "Meta tag", "One tag in the head of your homepage."],
  ["mail", "Role mailbox", "A code sent to admin@, security@ or another role address at the domain."],
  ["badge", "Signed authorization", "A signed statement that our team checks by hand."],
];

// Prices and run times come from the packages the portal sells (src/lib/packages.ts), so this page cannot drift from them.
const priceList = PACKAGES.map((entry) => `${entry.name} ${priceLabel(entry)}`);
const prices = `${priceList.slice(0, -1).join(", ")} and ${priceList[priceList.length - 1]}`;
const usually = (tier: PackageTier) => durationBand(packagePriceCents(tier)).typical;
const quoteHref = `mailto:hello@hackmywebsite.ai?subject=${encodeURIComponent(ON_REQUEST.mailSubject)}`;

const faqs = [
  ["Is this a penetration test?", "It is an authorized, agent-run security assessment. Every finding carries the request and response that proves it. State-changing exploitation only runs with explicit consent on a verified target."],
  ["What do I need before my first run?", "A verified domain and a report passphrase. The portal shows which one is still missing. A test starts from your balance, which you can top up in advance. When your balance does not cover the price, you pay for that test at checkout."],
  ["What does it cost?", `One fixed price per test, excluding VAT: ${prices}. ${ON_REQUEST.name} tests are priced on request. A Pentest and a Deep test include one free retest within ${RETEST_DAYS} days after the test completes.`],
  ["What if nothing is found?", "A result counts as clean when coverage was complete, nothing was confirmed at medium or higher and nothing is suspected at high or critical. You then pay at most €50: the rest of the price is credited back to your balance at once, or after a check by our team when it is more than €250."],
  ["What if the run fails?", "A run that fails or ends without a usable result costs nothing, and its hold is released."],
  ["Can I cancel a run?", "Yes. A waiting run is cancelled at no cost. A working run stops within about ten minutes and you pay for the work done so far, never more than the price."],
  ["Does my balance expire, and can I get it back?", "Each top-up is valid for 42 days and we remind you 12 and 4 days before. Support can send the unused part of a top-up back to your card."],
  ["Can you read my report?", "No. The finished report is sealed to your report key, and only your passphrase unlocks that key. Staff and support can download only ciphertext. The run page shows finding titles with their severity and endpoint, and progress, during the run and afterwards. The evidence and the full report are stored only as the sealed bundle."],
  ["How do I open my report?", "We mail a link and a code that is valid for 48 hours. You open the report in your browser with that code and your passphrase: signed in, or on another device with the recovery kit you saved. You can request a new code when you need one."],
  ["What if I lose my passphrase?", "We cannot reset it, because we never receive it. Reports sealed with it stay closed. You can set a new key for future reports."],
  ["How do you know I own the site?", "Before a run you prove control with a DNS record, a file on the site, a meta tag, a code sent to a role mailbox at the domain, or a signed authorization. A proof is valid for 90 days and the check is repeated when the run starts."],
  ["Does a verification cover my subdomains?", "It covers the exact name and its www form. Any other subdomain is added and verified on its own."],
  ["Can I test a site I manage for a client?", "Yes, with proof from the owner: the client places the DNS record, file or meta tag, or signs an authorization that you upload and we confirm with the signer."],
  ["How long will it take?", `A Quick scan usually takes ${usually("RECON")} once it starts, a Pentest ${usually("PENTEST")} and a Deep test ${usually("DEEP")}. While you wait, the portal shows your place in the queue and an estimated start window, and you get an email when your run starts. The report of a Deep test follows once our team has reviewed the findings.`],
];

function SampleReportPreview() {
  const counts = severityCounts();
  const total = SAMPLE_FINDINGS.length;
  const top = SAMPLE_FINDINGS.slice(0, 3);
  return (
    <Link
      href="/sample-report"
      className="group block rounded-[2px] border border-slate-200 bg-white p-7 transition-all duration-300 hover:-translate-y-1 hover:border-slate-300 hover:shadow-[0_24px_50px_-36px_rgba(15,23,42,0.6)] motion-reduce:transition-none"
    >
      <div className="flex items-center justify-between gap-4">
        <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">
          {SAMPLE_META.target} / {SAMPLE_META.date}
        </p>
        <span className={SEVERITY_CHIP}>
          <span className={`h-1.5 w-1.5 rounded-full ${SEVERITY_STYLE.critical.dot}`} />
          Verdict
        </span>
      </div>
      <p className="mt-5 text-lg font-semibold tracking-tight text-slate-900">{SAMPLE_VERDICT.title}</p>
      <div className="mt-5 flex h-2 overflow-hidden rounded-[2px] bg-slate-100">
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
      <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
        {counts.map(({ severity, count }) => (
          <span key={severity}>
            <span className="font-medium text-slate-900">{count}</span> {SEVERITY_STYLE[severity].label.toLowerCase()}
          </span>
        ))}
      </p>
      <ul className="mt-6 divide-y divide-slate-100 border-t border-slate-100">
        {top.map((finding) => (
          <li key={finding.id} className="flex items-center gap-3 py-3">
            <FindingIcon title={finding.title} endpoint={finding.where} size="sm" />
            <span className={`${SEVERITY_CHIP} shrink-0`}>
              <span className={`h-1.5 w-1.5 rounded-full ${SEVERITY_STYLE[finding.severity].dot}`} />
              {SEVERITY_STYLE[finding.severity].label}
            </span>
            <span className="flex-1 text-sm text-slate-700">{finding.title}</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 flex items-center gap-1.5 text-xs font-medium text-blue-700">
        {total - top.length} more findings, the fix plan and what held up
        <Icon name="arrow_forward" size={14} className="transition-transform group-hover:translate-x-0.5" />
      </p>
    </Link>
  );
}

function SectionLabel({
  children,
  dark = false,
}: {
  children: ReactNode;
  dark?: boolean;
}) {
  return (
    <div
      className={`text-xs font-semibold uppercase tracking-[0.06em] ${
        dark ? "text-slate-500" : "text-slate-400"
      }`}
    >
      {children}
    </div>
  );
}

export default function HomePage() {
  return (
    <main>
      <SiteHeader />

      <section className="flex min-h-[100svh] items-center border-b border-slate-200 bg-white pb-24 pt-36">
        <div className="mx-auto w-full max-w-6xl px-6">
          <div className="max-w-3xl">
            <h1 className="text-[clamp(1.7rem,5.2vw,3.75rem)] font-medium leading-[1.06] tracking-[-0.035em] text-slate-900">
              <span className="block">You gotta hack yourself</span>
              <span className="block w-fit bg-linear-to-r from-slate-400 via-slate-400 to-blue-400 bg-clip-text pb-[0.06em] text-transparent">
                before they wreck yourself.
              </span>
            </h1>
            <div className="mt-10 space-y-1 text-base leading-7 text-slate-500">
              <p>Cause they&apos;ll be bad for your health</p>
              <p>They come real stealth, dropping swarms on your .coms</p>
              <p>Sounding no alarms</p>
            </div>
            <div className="mt-12 flex flex-wrap items-center gap-8">
              <Link
                className="rounded-[2px] bg-linear-to-r from-blue-600 to-blue-500 px-5 py-3 text-sm font-medium text-white shadow-[0_10px_24px_-14px_rgba(37,99,235,0.55)] transition-colors hover:from-blue-700 hover:to-blue-600"
                href="/start"
              >
                Start an assessment
              </Link>
              <a className="group inline-flex items-center gap-2 text-sm text-slate-500 hover:text-slate-900" href="#how">
                How it works
                <Icon
                  name="arrow_downward"
                  size={18}
                  className="text-blue-600 transition-transform group-hover:translate-y-0.5"
                />
              </a>
            </div>
          </div>
        </div>
      </section>

      <section className="border-b border-slate-200 bg-slate-50 py-28 sm:py-36">
        <div className="mx-auto grid max-w-6xl gap-16 px-6 lg:grid-cols-[1fr_1fr] lg:items-start">
          <Reveal>
            <SectionLabel>Why we exist</SectionLabel>
            <h2 className="mt-4 text-3xl font-semibold tracking-tight sm:text-4xl">
              We are the good guys.
            </h2>
            <div className="mt-6 max-w-lg space-y-4 text-base leading-7 text-slate-600">
              <p>
                Somebody is going to test your website. The only question is whether it is an attacker
                or you.
              </p>
              <p>
                We built hackmywebsite.ai so it can be you. Our agents probe your site the way an
                attacker would, but with your permission, for your eyes only, and with the fix written
                next to every problem they find.
              </p>
              <p>
                We are not here to scare you. We want to help you close the holes before someone else
                finds them.
              </p>
            </div>
          </Reveal>
          <div className="grid gap-4">
            {promises.map((item, index) => (
              <Reveal key={item.title} delay={index * 80}>
                <div className="flex gap-5 rounded-[2px] border border-slate-200 bg-white p-6">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[2px] bg-linear-to-br from-blue-600 to-blue-500 text-white">
                    <Icon name={item.icon} />
                  </span>
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">{item.title}</h3>
                    <p className="mt-1 text-sm leading-6 text-slate-500">{item.text}</p>
                  </div>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <section id="how" className="border-b border-slate-200 bg-white py-28 sm:py-36">
        <div className="mx-auto max-w-6xl px-6">
          <Reveal>
            <SectionLabel>Method</SectionLabel>
            <h2 className="mt-4 max-w-xl text-3xl font-semibold tracking-tight sm:text-4xl">
              Four moves. No noise.
            </h2>
            <p className="mt-6 max-w-lg text-base leading-7 text-slate-600">
              From sign-up to sealed report in four steps. You decide what is tested and what it may
              cost, and you can follow every step in the portal.
            </p>
          </Reveal>
          <div className="mt-16 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {steps.map((step, index) => (
              <Reveal key={step.title} delay={index * 70}>
                <div className="h-full rounded-[2px] border border-slate-200 p-7">
                  <span className="inline-flex h-11 w-11 items-center justify-center rounded-[2px] border border-slate-200 text-slate-500">
                    <Icon name={step.icon} />
                  </span>
                  <h3 className="mt-8 text-base font-semibold text-slate-900">{step.title}</h3>
                  <p className="mt-2 text-sm leading-6 text-slate-500">{step.text}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <section className="border-b border-slate-200 bg-white py-28 sm:py-36">
        <div className="mx-auto max-w-6xl px-6">
          <Reveal>
            <SectionLabel>The swarm</SectionLabel>
            <div className="mt-4 grid gap-8 lg:grid-cols-[0.9fr_1.1fr] lg:items-end">
              <h2 className="max-w-xl text-3xl font-semibold tracking-tight sm:text-4xl">
                Optimized agents. One job: find the weakness.
              </h2>
              <p className="max-w-md text-base leading-7 text-slate-600">
                Specialist agents that think like an attacker and prove what they find. They share
                everything on one board, so one agent&apos;s clue becomes the next agent&apos;s lead.
                Select an agent to see what it does.
              </p>
            </div>
          </Reveal>
          <Reveal delay={60}>
            <SwarmRoles />
          </Reveal>
        </div>
      </section>

      <section id="evidence" className="border-b border-slate-200 bg-slate-50 py-28 sm:py-36">
        <div className="mx-auto grid max-w-6xl gap-16 px-6 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
          <Reveal>
            <SectionLabel>Sample report</SectionLabel>
            <h2 className="mt-4 text-3xl font-semibold tracking-tight sm:text-4xl">
              A finding is a claim with the receipt.
            </h2>
            <div className="mt-6 max-w-md space-y-4 text-base leading-7 text-slate-600">
              <p>
                Every confirmed finding includes the request, the response, what it means for you and
                how to fix it. No vague warnings, no padding.
              </p>
              <p>
                This is a real report from a run against {SAMPLE_META.target}, a test app we built to be
                insecure on purpose. Synthetic data, real findings.
              </p>
            </div>
            <Link
              href="/sample-report"
              className="group mt-8 inline-flex items-center gap-2 rounded-[2px] bg-linear-to-r from-blue-600 to-blue-500 px-5 py-3 text-sm font-medium text-white shadow-[0_10px_24px_-14px_rgba(37,99,235,0.55)] hover:from-blue-700 hover:to-blue-600"
            >
              Read the sample report
              <Icon name="arrow_forward" size={18} className="transition-transform group-hover:translate-x-0.5" />
            </Link>
          </Reveal>
          <Reveal delay={100}>
            <SampleReportPreview />
          </Reveal>
        </div>
      </section>

      <section id="pricing" className="border-b border-slate-200 bg-white py-28 sm:py-36">
        <div className="mx-auto max-w-6xl px-6">
          <Reveal>
            <SectionLabel>Pricing</SectionLabel>
            <h2 className="mt-4 text-3xl font-semibold tracking-tight sm:text-4xl">
              Three packages. One fixed price each.
            </h2>
            <p className="mt-6 max-w-xl text-base leading-7 text-slate-600">
              One price per test, excluding VAT, and a test never costs more than its price. A Pentest and a
              Deep test include one free retest of the same domain within {RETEST_DAYS} days after the test
              completes.
            </p>
          </Reveal>
          <div className="mt-16 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {PACKAGES.map((entry, index) => {
              const tier = ASSESSMENT_TIERS.find((candidate) => candidate.id === entry.tier);
              const featured = entry.tier === "PENTEST";
              return (
                <Reveal key={entry.tier} delay={index * 60}>
                  <div
                    className={`flex h-full flex-col rounded-[2px] border p-7 ${
                      featured ? "border-blue-600 bg-blue-50/40" : "border-slate-200"
                    }`}
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <h3 className="text-base font-semibold text-slate-900">{entry.name}</h3>
                      {featured ? (
                        <span className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">
                          good first choice
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-6 text-3xl font-semibold tracking-tight text-slate-900">
                      {entry.fromPrice ? <span className="mr-2 text-sm font-normal text-slate-500">from</span> : null}
                      {formatPrice(entry.priceCents)}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">excluding VAT</p>
                    {tier ? (
                      <p className="mt-4 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">
                        <Icon name="summarize" size={14} />
                        {tier.briefings}
                      </p>
                    ) : null}
                    <p className="mt-5 text-sm leading-6 text-slate-600">{entry.summary}</p>
                    <ul className="mt-5 space-y-2">
                      {entry.contents.map((item) => (
                        <li key={item} className="flex gap-2 text-sm leading-6 text-slate-500">
                          <Icon name="check" size={16} className="mt-1 shrink-0 text-blue-700" />
                          {item}
                        </li>
                      ))}
                    </ul>
                    <Link
                      className={`mt-auto pt-10 text-sm font-medium ${
                        featured ? "text-blue-700" : "text-slate-700"
                      } hover:underline`}
                      href="/start"
                    >
                      Start
                    </Link>
                  </div>
                </Reveal>
              );
            })}
            <Reveal delay={PACKAGES.length * 60}>
              <div className="flex h-full flex-col rounded-[2px] border border-slate-200 p-7">
                <h3 className="text-base font-semibold text-slate-900">{ON_REQUEST.name}</h3>
                <p className="mt-6 text-3xl font-semibold tracking-tight text-slate-900">{ON_REQUEST.priceLabel}</p>
                <p className="mt-5 text-sm leading-6 text-slate-600">{ON_REQUEST.summary}</p>
                <ul className="mt-5 space-y-2">
                  {ON_REQUEST.contents.map((item) => (
                    <li key={item} className="flex gap-2 text-sm leading-6 text-slate-500">
                      <Icon name="check" size={16} className="mt-1 shrink-0 text-blue-700" />
                      {item}
                    </li>
                  ))}
                </ul>
                <a className="mt-auto pt-10 text-sm font-medium text-slate-700 hover:underline" href={quoteHref}>
                  Ask for a quote
                </a>
              </div>
            </Reveal>
          </div>
          <p className="mt-10 max-w-2xl text-sm leading-6 text-slate-500">
            Where VAT applies, Stripe adds it at checkout. A test that ends early or that you stop costs the work
            done, up to the price. A clean result costs at most €50: the rest of the price is credited back to your
            balance, and a credit above €250 is checked by our team first. Balance you have not used expires 42 days
            after it was added.
          </p>
        </div>
      </section>

      <section className="border-b border-slate-200 bg-slate-900 py-28 text-white sm:py-36">
        <div className="mx-auto max-w-6xl px-6">
          <div className="grid gap-16 lg:grid-cols-[1.1fr_0.9fr] lg:items-center">
            <Reveal>
              <SectionLabel dark>
                Sealed
              </SectionLabel>
              <h2 className="mt-4 text-3xl font-semibold tracking-tight sm:text-4xl">
                A report only you can open.
              </h2>
              <p className="mt-6 max-w-lg text-base leading-7 text-slate-400">
                When the run ends, the report is sealed to your key. A 48-hour code arrives by email. You
                open the report signed in, or on any device with the recovery kit you saved, and your
                browser decrypts it with a passphrase that never leaves your device. Staff and support
                can only download ciphertext, so nobody at our end can open a stored report.
              </p>
            </Reveal>
            <Reveal delay={100}>
              <div className="grid gap-4 sm:grid-cols-3">
                {[
                  ["schedule", "48h", "code"],
                  ["key", "Your key", "no master"],
                  ["visibility_off", "Ciphertext", "at rest"],
                ].map(([icon, value, label]) => (
                  <div key={label} className="rounded-[2px] border border-slate-700 p-5">
                    <Icon name={icon} size={20} className="text-slate-500" />
                    <p className="mt-6 font-mono text-lg">{value}</p>
                    <p className="mt-1 text-[11px] text-slate-500">{label}</p>
                  </div>
                ))}
              </div>
            </Reveal>
          </div>
        </div>
      </section>

      <section className="border-b border-slate-200 bg-white py-28 sm:py-36">
        <div className="mx-auto max-w-6xl px-6">
          <Reveal>
            <SectionLabel>Ownership</SectionLabel>
            <h2 className="mt-4 max-w-xl text-3xl font-semibold tracking-tight sm:text-4xl">
              We only scan what you can prove is yours.
            </h2>
            <p className="mt-6 max-w-lg text-base leading-7 text-slate-600">
              Testing a site you do not own is an attack, not an assessment. That is why every run
              starts with proof of control, and the check is repeated when the run begins. One proof is
              enough.
            </p>
          </Reveal>
          <div className="mt-16 grid gap-6 sm:grid-cols-2 lg:grid-cols-5">
            {ownership.map(([icon, title, text], index) => (
              <Reveal key={title} delay={index * 60}>
                <div className="h-full rounded-[2px] border border-slate-200 p-7">
                  <Icon name={icon} size={22} className="text-slate-500" />
                  <h3 className="mt-8 text-base font-semibold text-slate-900">{title}</h3>
                  <p className="mt-2 text-sm leading-6 text-slate-500">{text}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <section className="border-b border-slate-200 bg-slate-50 py-28 sm:py-36">
        <div className="mx-auto grid max-w-6xl gap-16 px-6 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
          <Reveal>
            <SectionLabel>Queue</SectionLabel>
            <h2 className="mt-4 text-3xl font-semibold tracking-tight sm:text-4xl">
              You always know where you are.
            </h2>
            <p className="mt-6 max-w-sm text-base leading-7 text-slate-600">
              Position and an estimated start window from the moment you queue. Runs wait in line so
              every assessment gets its full share of agent time. You get an email when yours starts,
              and you can cancel a queued run at no cost.
            </p>
          </Reveal>
          <Reveal delay={100}>
            <div className="rounded-[2px] border border-slate-200 bg-white p-2">
              <div className="grid grid-cols-2 border-b border-slate-200 px-5 py-4 text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">
                <span>package</span>
                <span>typical run time</span>
              </div>
              {PACKAGES.map((entry) => (
                <div
                  key={entry.tier}
                  className="grid grid-cols-2 border-b border-slate-100 px-5 py-4 text-sm text-slate-600 last:border-0"
                >
                  <span className="font-medium text-slate-900">{entry.name}</span>
                  <span>{usually(entry.tier)}</span>
                </div>
              ))}
            </div>
          </Reveal>
        </div>
      </section>

      <section id="faq" className="border-b border-slate-200 bg-white py-28 sm:py-36">
        <div className="mx-auto max-w-6xl px-6">
          <Reveal>
            <SectionLabel>FAQ</SectionLabel>
            <h2 className="mt-4 text-3xl font-semibold tracking-tight sm:text-4xl">Questions.</h2>
          </Reveal>
          <div className="mt-12 max-w-3xl">
            {faqs.map(([question, answer], index) => (
              <Reveal key={question} delay={index * 40}>
                <details className="group border-b border-slate-200 py-5">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-6 text-base font-medium text-slate-900 [&::-webkit-details-marker]:hidden">
                    {question}
                    <Icon
                      name="add"
                      size={20}
                      className="text-slate-400 transition-transform group-open:rotate-45"
                    />
                  </summary>
                  <p className="mt-4 max-w-2xl text-sm leading-6 text-slate-500">{answer}</p>
                </details>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <section className="bg-slate-900 py-28 text-white sm:py-36">
        <div className="mx-auto flex max-w-6xl flex-col gap-10 px-6 sm:flex-row sm:items-end sm:justify-between">
          <Reveal>
            <h2 className="max-w-lg text-3xl font-semibold tracking-tight sm:text-4xl">
              Find out what is exposed.
            </h2>
          </Reveal>
          <Reveal delay={80}>
            <div className="flex flex-wrap gap-4">
              <Link
                className="rounded-[2px] bg-linear-to-r from-white to-blue-100 px-6 py-3.5 text-sm font-medium text-slate-900 hover:to-blue-200"
                href="/start"
              >
                Start
              </Link>
              <a
                className="rounded-[2px] border border-slate-600 px-6 py-3.5 text-sm font-medium text-white hover:border-slate-400"
                href="mailto:hello@hackmywebsite.ai"
              >
                Talk to us
              </a>
            </div>
          </Reveal>
        </div>
      </section>
    </main>
  );
}




