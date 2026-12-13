// Shared class strings so the site and the portal use one button language.
// Add size classes (padding, text size) where the button is used.

/** Main action: a light blue gradient with a faint blue shadow. White text stays readable on both ends. */
export const BTN_PRIMARY =
  "inline-flex items-center justify-center gap-2 rounded-[2px] bg-linear-to-r from-blue-600 to-blue-500 font-medium text-white shadow-[0_10px_24px_-14px_rgba(37,99,235,0.55)] transition-colors hover:from-blue-700 hover:to-blue-600 disabled:cursor-wait disabled:from-slate-400 disabled:to-slate-400 disabled:shadow-none";

/** Secondary action on a light surface. */
export const BTN_SECONDARY =
  "inline-flex items-center justify-center gap-2 rounded-[2px] border border-slate-300 bg-white text-slate-700 transition-colors hover:border-slate-500 hover:text-slate-900";

/** One answer to choose: a card around a radio button or a tick box. The whole card can be pressed. */
export const CHOICE =
  "rounded-[2px] border border-slate-200 bg-white transition-colors hover:border-slate-400 has-[:checked]:border-blue-700 has-[:checked]:bg-blue-50 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-blue-700";

/** The Elite choice: a card like CHOICE, but with a light blue edge and room for its corner label. */
export const CHOICE_ELITE =
  "relative rounded-[2px] border border-blue-200 bg-white transition-colors hover:border-blue-400 has-[:checked]:border-blue-700 has-[:checked]:bg-blue-50 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-blue-700";

/** The label in the top corner of the Elite choice: the gradient of the main buttons, the inner corner a little rounder. */
export const CORNER_LABEL =
  "absolute -end-px -top-px inline-flex items-center gap-1 rounded-se-[2px] rounded-es-[6px] bg-linear-to-r from-blue-600 to-blue-500 px-2.5 py-1 text-[10px] font-semibold uppercase leading-4 tracking-[0.08em] text-white shadow-[0_10px_24px_-14px_rgba(37,99,235,0.55)]";

/** The radio button or tick box in it, as large as every tick box of the site. The card shows the keyboard focus. */
export const CHOICE_INPUT = "h-5 w-5 shrink-0 accent-blue-700 outline-none";

/** The one field of a step. Its text is 16 pixels, so a phone does not zoom in on it. */
export const STEP_INPUT =
  "w-full rounded-[2px] border border-slate-300 bg-white px-4 py-3.5 text-base text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-700/20";
