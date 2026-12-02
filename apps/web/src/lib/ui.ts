// Shared class strings so the site and the portal use one button language.
// Add size classes (padding, text size) where the button is used.

/** Main action: a light blue gradient with a faint blue shadow. White text stays readable on both ends. */
export const BTN_PRIMARY =
  "inline-flex items-center justify-center gap-2 rounded-[2px] bg-linear-to-r from-blue-600 to-blue-500 font-medium text-white shadow-[0_10px_24px_-14px_rgba(37,99,235,0.55)] transition-colors hover:from-blue-700 hover:to-blue-600 disabled:cursor-wait disabled:from-slate-400 disabled:to-slate-400 disabled:shadow-none";

/** Secondary action on a light surface. */
export const BTN_SECONDARY =
  "inline-flex items-center justify-center gap-2 rounded-[2px] border border-slate-300 bg-white text-slate-700 transition-colors hover:border-slate-500 hover:text-slate-900";
