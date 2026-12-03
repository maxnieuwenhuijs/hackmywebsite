import type { Metadata } from "next";
import Link from "next/link";
import { Icon } from "@/components/icon";
import { abuseEmail } from "@/lib/abuse-contact";
import { inspectConfirmLink } from "@/lib/email-change";
import { EMAIL_CHANGE_LINK_HOURS } from "@/lib/email-change-core";
import { maskAddress } from "@/lib/email-core";
import { BTN_PRIMARY } from "@/lib/ui";
import { confirmAddressAction } from "./actions";

// Where the link in a confirmation mail of an address change lands (S3b, src/lib/email-change.ts).
//
// Opening this page changes nothing: the link is only used when the button is pressed, so a mail
// scanner that fetches every link does not confirm anything. Nobody needs to be signed in: the link
// itself proves the mailbox it was sent to. A new address that belongs to another account, or to a
// staff list, is refused here, where only the owner of that mailbox reads it.

export const metadata: Metadata = {
  title: "Confirm a sign-in address | hackmywebsite.ai",
  robots: { index: false, follow: false },
  // The address of this page holds the one-time token: never pass it on to another site.
  referrer: "no-referrer",
};
export const dynamic = "force-dynamic";

const INVALID = `A confirmation link works once, for ${EMAIL_CHANGE_LINK_HOURS} hours, and only while its request is open. Sign in and ask again on your Account page if you still need the change.`;

const REFUSED: Record<string, string> = {
  taken:
    "This address already belongs to an account, so it cannot become the sign-in address of another account. Nothing was changed. To use this address there, the account it belongs to has to be closed first. Or choose another address.",
  "staff-address": "This address cannot become the sign-in address of a customer account. Nothing was changed.",
};

const DONE: Record<string, { title: string; text: string }> = {
  ready: {
    title: "Address confirmed",
    text: "Both addresses are confirmed. Our staff complete the change next. You get a mail at both addresses when it is done. Until then, sign in with your current address.",
  },
  new: {
    title: "Address confirmed",
    text: "This address is confirmed. The change also needs a confirmation from the current sign-in address of the account: we mailed it a link.",
  },
  old: {
    title: "Change confirmed",
    text: "The change is confirmed from your current address. It also needs a confirmation from the new address: we mailed it a link.",
  },
};

function Frame({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-[80vh] max-w-md flex-col justify-center px-6 py-20">
      <Link className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.06em] text-slate-900" href="/">
        <Icon name="arrow_back" size={16} />
        hackmywebsite.ai
      </Link>
      <section className="mt-8 rounded-[2px] border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">Sign-in address</p>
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

  if (typeof params.done === "string" && Object.hasOwn(DONE, params.done)) {
    const done = DONE[params.done];
    return (
      <Frame title={done.title}>
        <Text>{done.text}</Text>
      </Frame>
    );
  }
  if (params.error === "rate") {
    return (
      <Frame title="Too many attempts">
        <Text>Too many confirmations were tried from this network. Wait a few minutes and open the link again.</Text>
      </Frame>
    );
  }
  if (typeof params.error === "string" && Object.hasOwn(REFUSED, params.error)) {
    return (
      <Frame title="This address cannot be used">
        <Text>{REFUSED[params.error]}</Text>
      </Frame>
    );
  }

  const view = params.error ? ({ state: "invalid" } as const) : await inspectConfirmLink(params.token);
  if (view.state === "invalid") {
    return (
      <Frame title="This link no longer works">
        <Text>{INVALID}</Text>
        <p className="mt-6">
          <Link className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`} href="/account">
            Open your account
          </Link>
        </p>
      </Frame>
    );
  }
  if (view.state === "refused") {
    return (
      <Frame title="This address cannot be used">
        <Text>{REFUSED[view.reason]}</Text>
      </Frame>
    );
  }

  const token = typeof params.token === "string" ? params.token : "";
  return view.side === "new" ? (
    <Frame title="Confirm your new sign-in address">
      <Text>You are about to confirm that this address is yours:</Text>
      <p className="mt-1 break-all text-sm font-semibold text-slate-900">{view.newEmail}</p>
      <Text>
        Once our staff complete the change, it becomes the sign-in address of the account {maskAddress(view.oldEmail)}. Nothing changes before
        that.
      </Text>
      <form action={confirmAddressAction} data-confirm-address className="mt-6">
        <input type="hidden" name="token" value={token} />
        <button type="submit" className={`${BTN_PRIMARY} w-full px-4 py-3 text-sm`}>
          Confirm this address
        </button>
      </form>
      <p className="mt-4 text-xs leading-5 text-slate-500">Did you not ask for this? Close this page: nothing happens until the button is pressed.</p>
    </Frame>
  ) : (
    <Frame title="Confirm the change of your sign-in address">
      <Text>You are about to confirm that the sign-in address of your account</Text>
      <p className="mt-1 break-all text-sm font-semibold text-slate-900">{view.oldEmail}</p>
      <Text>
        may change to {maskAddress(view.newEmail)}. Nothing changes until the new address is confirmed too and our staff complete the change.
      </Text>
      <form action={confirmAddressAction} data-confirm-address className="mt-6">
        <input type="hidden" name="token" value={token} />
        <button type="submit" className={`${BTN_PRIMARY} w-full px-4 py-3 text-sm`}>
          Confirm the change
        </button>
      </form>
      <p className="mt-4 text-xs leading-5 text-slate-500">
        Did you not ask for this? Close this page and write to {abuseEmail()}: nothing happens until the button is pressed.
      </p>
    </Frame>
  );
}
