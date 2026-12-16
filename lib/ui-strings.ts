// The words the site's own code writes, in every language the site serves.
//
// Page copy lives in content/*.json. Everything else a visitor reads comes
// from here: a tool's labels, buttons, placeholders, progress and result
// states, error messages and their fixes, aria-labels, the header's and the
// footer's own words. A component never writes a sentence inline.
//
// How a page uses it: the page (a server component) knows its language
// (siteConfig.language) and passes `uiStringsFor(language)` to its
// "use client" tool as a prop; the tool renders `t.someKey`. This module
// imports nothing, so a client component that imports it ships only these
// strings, never lib/site-config.json.

/** Every string the site's code uses, in the primary language. */
const primary = {
  // The wall recolor tool
  toolTitle: "Wall color editor",
  choosePhoto: "Choose photo",
  fileHint: "Drop a JPG, PNG or WebP here. Your photo stays on this device.",
  replacePhoto: "Change photo",
  mode: "Paint mode",
  options: "More options",
  tolerance: "Edge tolerance",
  brushSize: "Brush size",
  dropHere: "Drop a room photo here, or",
  trySample: "Try the sample room",
  startRecolor: "Add a room photo to start",
  recolorReady: "Pick a color, then tap a wall",
  working: "Reading your photo…",
  tapHint: "Tap the wall in your photo to paint it",
  colorLabel: "Paint color",
  brushAdd: "Add",
  brushErase: "Erase",
  undo: "Undo",
  reset: "Start over",
  compare: "Compare",
  before: "Before",
  after: "After",
  exportPng: "Export a clean PNG",
  exportWorking: "Preparing PNG…",
  statusReady: "Photo loaded. Tap a wall to paint it.",
  statusEmpty: "Choose a photo to begin.",
  statusExported: "PNG saved. Your photo never left this device.",
  errorType: "That file isn't a JPG, PNG or WebP photo.",
  errorDecode: "This photo couldn't be read. Try another file.",
  errorTooLarge: "This file is over {limit}. Trim it or pick a smaller one.",
  exportError: "The PNG couldn't be prepared. Try again.",
  // Contact form
  contactName: "Your name",
  contactEmail: "Your email",
  contactMessage: "Your message",
  contactSend: "Send message",
  contactSending: "Sending…",
  contactOk: "Message stored. The owner reads every message and replies by email.",
  contactFail: "The message couldn't be stored. Please try again in a moment.",
  contactInvalid: "Add your email and a short message first.",
  // Chrome
  menuOpen: "Menu",
  skipToContent: "Skip to content",
} satisfies Record<string, string>;

export type UiStringKey = keyof typeof primary;
export type UiStrings = Record<UiStringKey, string>;

/** Each secondary language, keyed by its locale code. The site is
 * English-only this version, so the map stays empty. */
const translations: Record<string, Partial<UiStrings>> = {};

/** The strings of one language, the primary text filling any key it lacks. */
export function uiStringsFor(language: string): UiStrings {
  const code = (language || "").trim().toLowerCase();
  const own = translations[code] ?? translations[code.split("-")[0]] ?? {};
  return { ...primary, ...own } as UiStrings;
}

/** Fill "{name}" slots: formatMessage(t.toolErrorTooLarge, { limit: "50 MB" }). */
export function formatMessage(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (slot, name: string) => (name in values ? String(values[name]) : slot));
}

/** A number as this language writes it (1,234.5 or 1.234,5). */
export function formatNumber(value: number, language: string, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(language || "en", options).format(value);
}

/** A price in its own currency, as this language writes it (R$ 29,90, 9,99 €). */
export function formatPrice(amount: number, currency: string, language: string): string {
  return new Intl.NumberFormat(language || "en", { style: "currency", currency }).format(amount);
}
