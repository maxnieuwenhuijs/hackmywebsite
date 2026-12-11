"use client";

// One screen per step, for the pages where a customer does a few things in a row: a new test, the report key,
// the proof of a domain and signing in. A step is one question, very little text and one big button.
//
// Three ways to use it:
//   StepFlow    every step is on the page and one is in view. Next and Back change the screen at once, without
//               asking the server. The step is in the address (?step=2), so the browser's own back button and a
//               reload work, and so are the choices named in `remember`, so they survive a reload as well.
//   StepScreen  one step that is a page of its own (the next step is another address). Same look, same behaviour.
//   StepCard    the same, in a card on a page with a look of its own: signing in.
//
// Steps are presentation only. A server action checks everything again, whatever step it was sent from.

import Link, { useLinkStatus } from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { Icon } from "@/components/icon";
import { useT } from "@/i18n/client";
import { BTN_PRIMARY, CHOICE } from "@/lib/ui";

// ------------------------------------------------------------------ looks

const BIG_BUTTON = `${BTN_PRIMARY} w-full px-8 py-4 text-base sm:w-auto sm:min-w-56`;

// --------------------------------------------------------------- arriving

// The screen that was here before this one, and where it stands in its flow. Null until the first screen of this
// visit has been shown: that one does not move in, and keeps the focus where the browser put it.
let previous: { screen: string; order: number } | null = null;
// Set by "Back", for the one screen it leads to.
let goingBack = false;

// A new screen comes in from the side it is on, and from the other side going back.
const FROM_NEXT = "[--step-from:1.75rem] rtl:[--step-from:-1.75rem]";
const FROM_BACK = "[--step-from:-1.75rem] rtl:[--step-from:1.75rem]";

const flowOf = (screen: string) => screen.split(":")[0];

/** How a screen comes in. The same screen again, after a refused answer for example, does not move. */
function entrance(screen: string, order: number) {
  if (!previous || previous.screen === screen) return "";
  // An earlier step is the way back in the same flow only: the first step of a new flow is not.
  const back = goingBack || (order < previous.order && flowOf(screen) === flowOf(previous.screen));
  return `animate-step-in motion-reduce:animate-none ${back ? FROM_BACK : FROM_NEXT}`;
}

/** Brings a screen to the visitor: it moves in, its top is in view and its heading has the focus. */
function useArrival(screen: string, order: number) {
  const frame = useRef<HTMLDivElement>(null);
  const [arrival, setArrival] = useState(() => ({ screen, motion: entrance(screen, order) }));
  if (arrival.screen !== screen) setArrival({ screen, motion: entrance(screen, order) });
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (shown.current === screen) return;
    const first = !previous;
    previous = { screen, order };
    goingBack = false;
    shown.current = screen;
    if (first || !frame.current) return;
    const heading = [...frame.current.querySelectorAll<HTMLElement>("[data-step-heading]")].find((entry) => entry.offsetParent !== null);
    heading?.focus({ preventScroll: true });
    // On a wide screen the flow starts at the top of the page. On a phone the menu stands above it.
    const top = frame.current.getBoundingClientRect().top + window.scrollY;
    window.scrollTo({ top: top < window.innerHeight * 0.25 ? 0 : top - 12 });
  }, [screen, order]);
  return { frame, motion: arrival.motion };
}

/** The way back to the screen before this one, when that is another page. */
function BackLink({ href }: { href: string }) {
  return (
    <Link
      className={BACK}
      href={href}
      data-step-back
      onNavigate={() => {
        goingBack = true;
      }}
    >
      <BackLabel />
    </Link>
  );
}

// ------------------------------------------------------------------ parts

/** "Back" and "Step 2 of 3" above a line that fills up. */
function Progress({ step, total, back }: { step: number; total: number; back?: React.ReactNode }) {
  const t = useT("portal.steps");
  return (
    <div>
      <div className="flex min-h-9 items-center justify-between gap-4 text-sm text-slate-600">
        {back ?? <span />}
        <p data-step-count={`${step}/${total}`}>{t("count", { step, total })}</p>
      </div>
      <div aria-hidden="true" className="mt-1 flex gap-1.5">
        {Array.from({ length: total }, (_, index) => (
          <span key={index} className="h-1 flex-1 overflow-hidden rounded-[2px] bg-slate-200">
            <span
              className={`block h-full origin-left bg-blue-600 transition-transform duration-300 motion-reduce:transition-none rtl:origin-right ${index < step ? "scale-x-100" : "scale-x-0"}`}
            />
          </span>
        ))}
      </div>
    </div>
  );
}

const BACK = "-ms-1 inline-flex items-center gap-1.5 rounded-[2px] px-1 py-2 font-medium hover:text-slate-900";

function BackLabel() {
  const t = useT("portal.steps");
  return (
    <>
      <Icon name="arrow_back" size={18} className="rtl:rotate-180" />
      {t("back")}
    </>
  );
}

function Heading({ title, lead, done = false }: { title: React.ReactNode; lead?: React.ReactNode; done?: boolean }) {
  return (
    <>
      {done ? <Icon name="check_circle" size={44} className="mt-8 block text-emerald-600" /> : null}
      <h1 data-step-heading tabIndex={-1} className={`${done ? "mt-4" : "mt-8"} text-3xl font-semibold tracking-tight break-words text-slate-900 outline-none`}>
        {title}
      </h1>
      {lead ? <p className="mt-2 text-sm leading-6 text-slate-600">{lead}</p> : null}
    </>
  );
}

/** Where the big button of a step stands: under the answers, and on a phone always at the bottom of the screen. */
export function StepFooter({ children }: { children: React.ReactNode }) {
  return (
    <div className="sticky bottom-0 z-10 -mx-4 mt-6 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:static sm:z-auto sm:mx-0 sm:mt-8 sm:border-0 sm:bg-transparent sm:p-0">
      {children}
    </div>
  );
}

/** The one big button of a step. While its form is on its way it turns round and cannot be pressed again. */
export function StepSubmit({
  children,
  icon = "arrow_forward",
  busy = false,
  disabled = false,
  className = "",
  ...rest
}: Omit<React.ComponentProps<"button">, "type"> & { icon?: string; busy?: boolean }) {
  const { pending } = useFormStatus();
  const waiting = pending || busy;
  return (
    <button {...rest} type="submit" disabled={disabled || waiting} aria-busy={waiting || undefined} className={`${BIG_BUTTON} ${waiting ? "disabled:from-blue-600 disabled:to-blue-500" : ""} ${className}`}>
      {children}
      <Icon
        name={waiting ? "progress_activity" : icon}
        size={20}
        className={waiting ? "animate-spin motion-reduce:animate-none" : icon === "arrow_forward" ? "rtl:rotate-180" : ""}
      />
    </button>
  );
}

/** The icon at the end of a link to the next screen. It turns round while that screen is on its way. */
export function LinkIcon({ icon = "arrow_forward", size = 20, className = "" }: { icon?: string; size?: number; className?: string }) {
  const { pending } = useLinkStatus();
  return (
    <Icon
      name={pending ? "progress_activity" : icon}
      size={size}
      className={`${pending ? "animate-spin motion-reduce:animate-none" : icon === "arrow_forward" ? "rtl:rotate-180" : ""} ${className}`}
    />
  );
}

/** The big button as a link, for a step whose next page needs nothing from this one. */
export function StepLink({ href, children, icon = "arrow_forward" }: { href: string; children: React.ReactNode; icon?: string }) {
  return (
    <Link href={href} className={BIG_BUTTON}>
      {children}
      <LinkIcon icon={icon} />
    </Link>
  );
}

/** One answer of a step where every answer is the way to the next screen: pressing it is enough. */
export function StepChoice({ href, icon, title, hint }: { href: string; icon: string; title: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <Link href={href} className={`flex items-center gap-4 p-4 ${CHOICE}`}>
      <Icon name={icon} size={24} className="shrink-0 text-blue-700" />
      <span className="min-w-0 flex-1">
        <span className="block font-semibold text-slate-900">{title}</span>
        {hint ? <span className="block text-sm leading-6 text-slate-500">{hint}</span> : null}
      </span>
      <LinkIcon className="shrink-0 text-slate-400" />
    </Link>
  );
}

// ------------------------------------------------------------------ fields

// What was typed in this visit, by the name of the field. In the memory of the page only.
const typed = new Map<string, string>();

/**
 * A field that still holds what was typed when the server refuses it. Never for a secret. A redirect after an
 * action builds the whole page anew, so the field cannot remember it by itself.
 */
export function KeptInput({ name, ...props }: { name: string } & Omit<React.ComponentProps<"input">, "name" | "value" | "defaultValue" | "onChange">) {
  const refused = useSearchParams().has("error");
  const [value, setValue] = useState<string | null>(null);
  return (
    <input
      {...props}
      name={name}
      value={value ?? (refused ? (typed.get(name) ?? "") : "")}
      onChange={(event) => {
        typed.set(name, event.target.value);
        setValue(event.target.value);
      }}
    />
  );
}

/** Something to copy exactly, with a button that does it. The labels come from the page. */
export function CopyValue({ value, label, testId }: { value: string; label: string; testId?: string }) {
  const t = useT("portal.steps");
  const box = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      // A browser that refuses: the value is selected, so the visitor can copy it by hand.
      if (box.current) window.getSelection()?.selectAllChildren(box.current);
    }
  }

  return (
    <div className="flex items-stretch rounded-[2px] border border-slate-300 bg-white">
      <pre ref={box} data-testid={testId} dir="ltr" className="min-w-0 flex-1 self-center px-4 py-3 font-mono text-sm leading-6 break-all whitespace-pre-wrap text-slate-900">
        {value}
      </pre>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={`${t("copy")}: ${label}`}
        className={`inline-flex shrink-0 items-center gap-1.5 border-s border-slate-200 px-4 text-sm font-medium transition-colors ${copied ? "text-emerald-700" : "text-blue-700 hover:bg-blue-50"}`}
      >
        <Icon name={copied ? "check" : "content_copy"} size={18} />
        <span className="hidden sm:inline">{copied ? t("copied") : t("copy")}</span>
      </button>
      <span role="status" className="sr-only">
        {copied ? t("copied") : ""}
      </span>
    </div>
  );
}

// On a phone an answer that comes into view, for example one that was forgotten, stays above the bar of the button.
const FRAME = "mx-auto w-full max-w-2xl max-sm:[&_:is(input,select,textarea)]:scroll-my-28";
// A screen that moves in is cut off at the sides. On a phone that is the edge of the glass, for the bar of the button.
const STAGE = "-mx-4 overflow-x-clip px-4 sm:mx-0 sm:px-0";

// ------------------------------------------------------- one step, one page

/** One step that is a page of its own. Without `step` it is a screen outside the count, such as the end of a flow. */
export function StepScreen({
  flow,
  id,
  step,
  total,
  title,
  lead,
  back,
  notice,
  done = false,
  label,
  children,
}: {
  /** The name of the flow, for the tests. */
  flow: string;
  /** The name of this screen: another name is another screen, which moves in and takes the focus. */
  id: string;
  step?: number;
  total?: number;
  title: React.ReactNode;
  lead?: React.ReactNode;
  /** The address of the step before this one. */
  back?: string;
  /** A message about the last attempt. */
  notice?: React.ReactNode;
  /** What the visitor came for is done: a green mark above the heading. */
  done?: boolean;
  /** What the screen is about, for a screen reader. */
  label?: string;
  children: React.ReactNode;
}) {
  // A screen outside the count comes after every step, or before them when nothing comes before it.
  const { frame, motion } = useArrival(`${flow}:${id}`, step ?? (back ? 99 : 0));
  const way = back ? <BackLink href={back} /> : undefined;
  return (
    <div ref={frame} className={FRAME} data-steps={flow} role={label ? "region" : undefined} aria-label={label}>
      {step && total ? <Progress step={step} total={total} back={way} /> : way ? <div className="text-sm text-slate-600">{way}</div> : null}
      <div>{notice}</div>
      <div className={STAGE}>
        <div key={id} data-step-screen={id} className={motion}>
          <Heading title={title} lead={lead} done={done} />
          {children}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------ one step, one card

/**
 * One step in a card, on a page that is no portal page. The step moves in; what stands above and below it in the
 * card is the same on every step, and stays where it is.
 */
export function StepCard({
  flow,
  id,
  step,
  top,
  bottom,
  className = "",
  children,
}: {
  /** The name of the flow, for the tests. */
  flow: string;
  /** The name of this step: another name is another screen, which moves in. */
  id: string;
  step: number;
  top: React.ReactNode;
  bottom: React.ReactNode;
  /** A height that fits every step keeps the card from jumping. */
  className?: string;
  children: React.ReactNode;
}) {
  const { frame, motion } = useArrival(`${flow}:${id}`, step);
  return (
    <div ref={frame} className={`flex flex-col rounded-[2px] border border-slate-200 bg-white p-6 shadow-sm sm:p-8 ${className}`} data-steps={flow}>
      <div>{top}</div>
      {/* A step that moves in is cut off at the edge of the card. */}
      <div className="-mx-6 overflow-x-clip px-6 sm:-mx-8 sm:px-8">
        <div key={id} data-step-screen={id} className={motion}>
          {children}
        </div>
      </div>
      <div className="mt-auto">{bottom}</div>
    </div>
  );
}

// -------------------------------------------------- several steps, one page

export type FlowStep = {
  id: string;
  /** The question. */
  title: React.ReactNode;
  /** At most one short line under it. */
  lead?: React.ReactNode;
  body: React.ReactNode;
  /** The big button, when it is another one than "Next". */
  end?: React.ReactNode;
  /** What the step before it did cannot be undone, so there is no way back. */
  final?: boolean;
};

const Choices = createContext<Record<string, string>>({});

/** The words that belong to what was chosen in an earlier step: the name of the chosen domain, for example. */
export function Chosen({ field, words }: { field: string; words: Record<string, React.ReactNode> }) {
  return <>{words[useContext(Choices)[field] ?? ""] ?? null}</>;
}

/** A tick box that has to be ticked only after a certain answer in an earlier step. */
export function TickWhen({ field, is, ...rest }: { field: string; is: string } & React.ComponentProps<"input">) {
  return <input {...rest} type="checkbox" required={useContext(Choices)[field] === is} />;
}

/** The answers in the form, of the fields the flow remembers. An empty tick box has no answer. */
function read(form: HTMLFormElement, fields: string[]): Record<string, string> {
  const data = new FormData(form);
  return Object.fromEntries(fields.flatMap((field) => (typeof data.get(field) === "string" ? [[field, String(data.get(field))]] : [])));
}

/** The first answer of the screen in view that is missing or wrong. */
function firstInvalid(screen: Element | null): HTMLInputElement | null {
  const fields = screen?.querySelectorAll<HTMLInputElement>("input, select, textarea") ?? [];
  return [...fields].find((field) => !field.checkValidity()) ?? null;
}

const NOTHING: Record<string, string> = {};

export function StepFlow({
  flow,
  steps,
  before = 0,
  reach = 1,
  start = 1,
  remember = NOTHING,
  implied = NOTHING,
  chosen = NOTHING,
  notice,
  onNext,
  busy = false,
  exit,
  children,
  className = "",
  ...form
}: {
  /** The name of the flow, for the tests. */
  flow: string;
  steps: FlowStep[];
  /** How many steps came before this page: they count in "Step 4 of 5". */
  before?: number;
  /** The last step the answers in the address allow. Further steps open one by one, with "Next". */
  reach?: number;
  /** The step to open when the address names none. */
  start?: number;
  /** Form fields whose answer is kept in the address, with the name they have there. Never a secret. */
  remember?: Record<string, string>;
  /** The answer a field has by itself, by form field: the address leaves that one out. */
  implied?: Record<string, string>;
  /** The answers the address already holds, by form field. */
  chosen?: Record<string, string>;
  /** A message about the last attempt. It goes when the visitor moves to another step. */
  notice?: React.ReactNode;
  /** Runs before the next screen, also after the last step. The screen stays when it answers false. */
  onNext?: (step: string) => boolean | Promise<boolean>;
  busy?: boolean;
  /** Where "Back" on the first step leads. */
  exit?: string;
} & Omit<React.ComponentProps<"form">, "ref" | "onSubmit" | "onChange" | "onReset">) {
  const t = useT("portal.steps");
  const params = useSearchParams();
  const pathname = usePathname();
  const node = useRef<HTMLFormElement>(null);
  const [answers, setAnswers] = useState(chosen);
  const [open, setOpen] = useState(reach);
  const total = steps.length;
  const asked = Math.trunc(Number(params.get("step") ?? start)) || 1;
  const current = Math.min(Math.max(asked, 1), Math.max(open, reach), total);
  const { frame, motion } = useArrival(`${flow}:${steps[current - 1].id}`, before + current);

  function address(step: number) {
    const query = new URLSearchParams(window.location.search);
    query.delete("error");
    if (node.current) {
      const now = read(node.current, Object.keys(remember));
      for (const [field, name] of Object.entries(remember)) {
        if (now[field] && now[field] !== implied[field]) query.set(name, now[field] === "on" ? "1" : now[field]);
        else query.delete(name);
      }
    }
    query.set("step", String(step));
    return `${pathname}?${query}`;
  }

  // `hmwStep` marks an address that "Next" opened: the one before it in the history is the step before.
  function go(step: number) {
    setOpen((value) => Math.max(value, step));
    window.history.pushState({ hmwStep: true }, "", address(step));
  }

  function stay(step: number) {
    window.history.replaceState({ hmwStep: Boolean(window.history.state?.hmwStep) }, "", address(step));
  }

  function back() {
    if (window.history.state?.hmwStep) window.history.back();
    else stay(current - 1);
  }

  // An address that asks for a step that is not open yet, after a reload for example, names the step in view again.
  useEffect(() => {
    if (params.has("step") && asked !== current) stay(current);
  });

  function changed() {
    if (!node.current) return;
    const now = read(node.current, Object.keys(remember));
    if (Object.keys(remember).every((field) => now[field] === answers[field])) return;
    setAnswers(now);
    stay(current);
  }

  // A field of an earlier step that is wrong after all, once the last one is sent: its step comes back in view.
  useEffect(() => {
    const form = node.current;
    function show(event: Event) {
      const screen = event.target instanceof Element ? event.target.closest("[data-step-screen]") : null;
      const index = steps.findIndex((entry) => entry.id === screen?.getAttribute("data-step-screen"));
      if (index >= 0 && index + 1 < current) stay(index + 1);
    }
    form?.addEventListener("invalid", show, true);
    return () => form?.removeEventListener("invalid", show, true);
  });

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    const ending = current === total;
    if (!ending || onNext) event.preventDefault();
    const wrong = firstInvalid(node.current?.querySelector(`[data-step-screen="${steps[current - 1].id}"]`) ?? null);
    if (wrong) {
      event.preventDefault();
      wrong.reportValidity();
      return;
    }
    if (busy || (onNext && !(await onNext(steps[current - 1].id)))) return;
    if (!ending) go(current + 1);
  }

  return (
    <form
      {...form}
      ref={node}
      className={`group ${className}`}
      onSubmit={(event) => void submit(event)}
      onChange={changed}
      onReset={() => requestAnimationFrame(changed)}
    >
      {/* What a server component hands over stands in an element of its own: React asks for a key otherwise. */}
      <>{children}</>
      <Choices.Provider value={answers}>
        <div ref={frame} className={FRAME} data-steps={flow}>
          <Progress
            step={before + current}
            total={before + total}
            back={
              steps[current - 1].final ? undefined : current > 1 ? (
                <button type="button" className={BACK} onClick={back} data-step-back>
                  <BackLabel />
                </button>
              ) : exit ? (
                <BackLink href={exit} />
              ) : undefined
            }
          />
          {params.has("error") ? <div>{notice}</div> : null}
          <div className={STAGE}>
            {steps.map((entry, index) => {
              const shown = index + 1 === current;
              return (
                <div key={entry.id} data-step-screen={entry.id} className={shown ? motion : "hidden"}>
                  <Heading title={entry.title} lead={entry.lead} />
                  <div>{entry.body}</div>
                  <StepFooter>
                    {entry.end ?? (
                      <StepSubmit formNoValidate busy={busy} data-step-next>
                        {t("next")}
                      </StepSubmit>
                    )}
                  </StepFooter>
                </div>
              );
            })}
          </div>
        </div>
      </Choices.Provider>
      {/* Without JavaScript the steps stand under each other, as one form. */}
      <noscript>
        <style>{"[data-step-screen]{display:block!important}[data-step-count],[data-step-next]{display:none!important}"}</style>
      </noscript>
    </form>
  );
}
