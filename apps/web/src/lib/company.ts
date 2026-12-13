// The company behind hackmywebsite.ai. The site footer shows these details, and every mail ends with
// the name and the KvK number: Dutch law asks for the trade register number on a website and in mail.
//
// `email` is the one address the site names for contact: the footer, the legal documents, a quote, the
// chat's "Email us" and, unless SUPPORT_EMAIL says otherwise, the support line of the portal and of our
// mail (supportEmail() in src/lib/email-sender.ts). Reports of abuse have their own address (abuse-contact.ts).
export const COMPANY = {
  name: "Nerd B.V.",
  url: "https://nerd.nl/",
  email: "info@hackmywebsite.ai",
  phone: "(+31) 6 10 71 26 55",
  phoneHref: "tel:+31610712655",
  kvk: "97323284",
  vat: "NL864514888B01",
} as const;
