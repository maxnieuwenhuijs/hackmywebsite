import type { LegalText } from "./types";

// The English text of cookies.nl.ts, article by article. Change one and change the other.
export const cookiesEn: LegalText = {
  title: "Cookie statement",
  summary:
    "Which cookies hackmywebsite.ai sets and why. We only use cookies the site needs in order to work: no analytics cookies, no advertising and no trackers.",
  articles: [
    {
      title: "Who we are",
      clauses: [
        "hackmywebsite.ai is a service of Nerd B.V., established in Almere, the Netherlands, and registered with the Dutch Chamber of Commerce under number 97323284. In this statement 'we' and 'us' mean Nerd B.V.",
        "This statement covers the website hackmywebsite.ai and the customer portal that belongs to it. What else we do with personal data is in our privacy statement.",
      ],
    },
    {
      title: "What a cookie is",
      clauses: [
        "A cookie is a small text file that a website stores in your browser. Your browser sends it along with the next request, so the website recognises you.",
        "We use no other techniques to follow you, such as tracking pixels or recognising your device by its characteristics.",
      ],
    },
    {
      title: "The cookies we set",
      clauses: [
        {
          text: "We set functional cookies only. Without them you cannot sign in, or the site does not remember your language.",
          table: {
            head: ["Cookie", "What it is for", "How long"],
            rows: [
              ["authjs.session-token", "Keeps you signed in to the portal. Scripts in the page cannot read this cookie.", "24 hours at most, or until you sign out"],
              ["authjs.csrf-token", "Protects forms against requests that do not come from you.", "Until you close the browser"],
              ["authjs.callback-url", "Remembers which page to return to after you sign in.", "Until you close the browser"],
              ["hmw_signin_to", "Remembers the email address we sent your sign-in mail to, so the sign-in page can show it and check your code.", "30 minutes"],
              ["hmw_signin", "Recognises the browser in which you asked for the sign-in mail, so the code in that mail works only there.", "30 minutes"],
              ["hmw-locale", "Remembers the language you chose in the language picker.", "1 year"],
            ],
          },
        },
        "On a secure connection the first three cookies carry the prefix '__Secure-' or '__Host-'. They are the same cookies.",
        "Staff of Nerd B.V. also receive cookies for their second sign-in step (hmw_2fa, hmw_2fa_setup and hmw_2fa_codes). Customers do not receive these cookies.",
      ],
    },
    {
      title: "Why we do not ask for consent",
      clauses: [
        "Cookies that are strictly necessary to deliver a service you ask for yourself need no consent under the Dutch Telecommunications Act (Telecommunicatiewet) and the ePrivacy Directive. All our cookies are of that kind. That is why you see no cookie banner here.",
        "If we ever want to use cookies that do need consent, we ask for it first and we change this statement.",
      ],
    },
    {
      title: "Files from other parties",
      clauses: [
        "The fonts and icons of the site are loaded from Google Fonts (fonts.googleapis.com and fonts.gstatic.com). Your browser fetches those files from Google directly. Google receives your IP address and details of your browser when it does. Google sets no cookies in the process.",
        "The flags in the language picker are loaded from react-circle-flags.pages.dev, an address hosted by Cloudflare. There too the host receives your IP address and details of your browser, and no cookies are set.",
        "Payment goes through a payment page of Stripe. On that page, and on Stripe's invoice pages, Stripe sets cookies of its own, among other things to prevent fraud. Stripe's cookie policy applies there.",
      ],
    },
    {
      title: "Removing or blocking cookies",
      clauses: [
        "You can remove or block cookies in your browser's settings. Signing out ends the session on all your devices.",
        "If you block our cookies, you cannot sign in to the portal and the site picks the language from your browser setting.",
      ],
    },
    {
      title: "Changes and contact",
      clauses: [
        "When the cookies on the site change, we change this statement. The top of the page shows which version you are reading and since when it applies.",
        "You can mail questions about cookies to info@hackmywebsite.ai.",
      ],
    },
  ],
};
