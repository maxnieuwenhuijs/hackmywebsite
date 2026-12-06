import type { Metadata } from "next";
import Link from "next/link";
import { Icon } from "@/components/icon";
import { abuseEmail } from "@/lib/abuse-contact";
import { inspectConfirmLink } from "@/lib/email-change";
import { EMAIL_CHANGE_LINK_HOURS } from "@/lib/email-change-core";
import { maskAddress } from "@/lib/email-core";
import { BTN_PRIMARY } from "@/lib/ui";
import { confirmAddressAction } from "./actions";
import { getT } from "@/i18n/server";

// Where the link in a confirmation mail of an address change lands (S3b, src/lib/email-change.ts).
//
// Opening this page changes nothing: the link is only used when the button is pressed, so a mail
// scanner that fetches every link does not confirm anything. Nobody needs to be signed in: the link
// itself proves the mailbox it was sent to. A new address that belongs to another account, or to a
// staff list, is refused here, where only the owner of that mailbox reads it.

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getT("confirmAddress"))("metaTitle"),
    robots: { index: false, follow: false },
    // The address of this page holds the one-time token: never pass it on to another site.
    referrer: "no-referrer",
  };
}
export const dynamic = "force-dynamic";

const REFUSED_KEY: Record<string, string> = { taken: "refused.taken", "staff-address": "refused.staffAddress" };

const DONE: Record<string, { title: string; text: string }> = {
  ready: { title: "done.addressConfirmed", text: "done.ready" },
  new: { title: "done.addressConfirmed", text: "done.new" },
  old: { title: "done.changeConfirmed", text: "done.old" },
};

async function Frame({ title, children }: { title: string; children: React.ReactNode }) {
  const t = await getT("confirmAddress");
  return (
    <main className="mx-auto flex min-h-[80vh] max-w-md flex-col justify-center px-6 py-20">
      <Link className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.06em] text-slate-900" href="/">
        <Icon name="arrow_back" size={16} />
        hackmywebsite.ai
      </Link>
      <section className="mt-8 rounded-[2px] border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("eyebrow")}</p>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight text-slate-900">{title}</h1>
        {children}
      </section>
    </main>
  );
}

function Text({ children }: { children: React.ReactNode }) {
  return <p className="mt-3 text-sm leading-6 text-slate-600">{children}</p>;
}

export default async function ConfirmAddressPage({ searchParams }: { searchParams: Promise<{ token?: string; done?: string; error?: string }> }) {
  const params = await searchParams;
  const t = await getT("confirmAddress");

  if (typeof params.done === "string" && Object.hasOwn(DONE, params.done)) {
    const done = DONE[params.done];
    return (
      <Frame title={t(done.title)}>
        <Text>{t(done.text)}</Text>
      </Frame>
    );
  }
  if (params.error === "rate") {
    return (
      <Frame title={t("rateTitle")}>
        <Text>{t("rateText")}</Text>
      </Frame>
    );
  }
  if (typeof params.error === "string" && Object.hasOwn(REFUSED_KEY, params.error)) {
    return (
      <Frame title={t("refusedTitle")}>
        <Text>{t(REFUSED_KEY[params.error])}</Text>
      </Frame>
    );
  }

  const view = params.error ? ({ state: "invalid" } as const) : await inspectConfirmLink(params.token);
  if (view.state === "invalid") {
    return (
      <Frame title={t("invalidTitle")}>
        <Text>{t("invalid", { hours: EMAIL_CHANGE_LINK_HOURS })}</Text>
        <p className="mt-6">
          <Link className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`} href="/account">
            {t("openAccount")}
          </Link>
        </p>
      </Frame>
    );
  }
  if (view.state === "refused") {
    return (
      <Frame title={t("refusedTitle")}>
        <Text>{t(REFUSED_KEY[view.reason])}</Text>
      </Frame>
    );
  }

  const token = typeof params.token === "string" ? params.token : "";
  return view.side === "new" ? (
    <Frame title={t("newTitle")}>
      <Text>{t("newIntro")}</Text>
      <p className="mt-1 break-all text-sm font-semibold text-slate-900">{view.newEmail}</p>
      <Text>{t("newBody", { old: maskAddress(view.oldEmail) })}</Text>
      <form action={confirmAddressAction} data-confirm-address className="mt-6">
        <input type="hidden" name="token" value={token} />
        <button type="submit" className={`${BTN_PRIMARY} w-full px-4 py-3 text-sm`}>
          {t("newButton")}
        </button>
      </form>
      <p className="mt-4 text-xs leading-5 text-slate-500">{t("notAsked")}</p>
    </Frame>
  ) : (
    <Frame title={t("oldTitle")}>
      <Text>{t("oldIntro")}</Text>
      <p className="mt-1 break-all text-sm font-semibold text-slate-900">{view.oldEmail}</p>
      <Text>{t("oldBody", { new: maskAddress(view.newEmail) })}</Text>
      <form action={confirmAddressAction} data-confirm-address className="mt-6">
        <input type="hidden" name="token" value={token} />
        <button type="submit" className={`${BTN_PRIMARY} w-full px-4 py-3 text-sm`}>
          {t("oldButton")}
        </button>
      </form>
      <p className="mt-4 text-xs leading-5 text-slate-500">
        {t("oldNotAsked", { abuse: abuseEmail() })}
      </p>
    </Frame>
  );
}
