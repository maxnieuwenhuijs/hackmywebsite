import type { LegalText } from "./types";

// The English text of cookies.nl.ts, article by article. Change one and change the other.
export const cookiesEn: LegalText = {
  title: "Cookie statement",
  summary:
    "Which cookies hackmywebsite.ai sets and why. The site needs a few cookies in order to work. Cookies for statistics are set only after you agreed to them.",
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
        "Apart from the cookies named here we use no techniques to follow you, such as recognising your device by its characteristics.",
      ],
    },
    {
      title: "The cookies we set",
      clauses: [
        {
          text: "Functional cookies are always set. Without them you cannot sign in, the site does not remember your language, the package you chose or your answer about cookies, and a new account cannot be linked to the referrer whose link brought the visitor.",
          table: {
            head: ["Cookie", "What it is for", "How long"],
            rows: [
              ["authjs.session-token", "Keeps you signed in to the portal. Scripts in the page cannot read this cookie.", "24 hours at most, or until you sign out"],
              ["authjs.csrf-token", "Protects forms against requests that do not come from you.", "Until you close the browser"],
              ["authjs.callback-url", "Remembers which page to return to after you sign in.", "Until you close the browser"],
              ["hmw_signin_to", "Remembers the email address we sent your sign-in mail to, so the sign-in page can show it and check your code.", "30 minutes"],
              ["hmw_signin", "Recognises the browser in which you asked for the sign-in mail, so the code in that mail works only there.", "30 minutes"],
              ["hmw-locale", "Remembers the language you chose in the language picker.", "1 year"],
              ["hmw_package", "Remembers the package you chose on the site, so you do not have to choose it again after you sign in.", "7 days at most, or until you order the test"],
              ["hmw_consent", "Remembers your answer to the question about cookies for statistics, so we ask it once.", "6 months"],
              ["hmw_ref", "Remembers the referral link you came through. When you create a new account in this browser, that account is attributed to the referrer (the person whose link you opened), who then receives the agreed referral fee. The cookie holds the code of the link, not who you are. We set it only when you open a referral link (an address of the form hackmywebsite.ai/r/...), and we do not use it for advertising.", "90 days"],
            ],
          },
        },
        {
          text: "Cookies for statistics are set only after you said yes to the question on the public pages. With them we see how many visitors the site has, which pages they read and which advertisement or site brought them.",
          table: {
            head: ["Cookie", "What it is for", "How long"],
            rows: [
              ["hmw_origin", "Remembers through which advertisement or site you reached us, so we can see which of them leads to a sign-up. It holds the name of the campaign or the site, not who you are.", "30 days"],
              ["_ga", "Google Analytics: tells the visits of one browser apart from those of another.", "2 years"],
              ["_ga_ followed by a code", "Google Analytics: keeps the state of your visit, so pages you view belong to one visit.", "2 years"],
            ],
          },
        },
        "On a secure connection the first three cookies carry the prefix '__Secure-' or '__Host-'. They are the same cookies.",
        "Staff of Nerd B.V. also receive cookies for their second sign-in step (hmw_2fa, hmw_2fa_setup and hmw_2fa_codes). Customers do not receive these cookies.",
      ],
    },
    {
      title: "When we ask for consent",
      clauses: [
        "Cookies that are strictly necessary to deliver a service you ask for yourself need no consent under the Dutch Telecommunications Act (Telecommunicatiewet) and the ePrivacy Directive. Our functional cookies are of that kind. The hmw_ref cookie is functional in that sense: we set it only when you open a referral link, and only to attribute a new account to the referrer.",
        "For the cookies for statistics we ask your consent first, with a question at the bottom of the public pages. Yes and no are one click each. Until you say yes, nothing of Google Analytics is loaded and those cookies are not set. You can change your answer at any time with 'Cookie settings' at the bottom of every page. If you withdraw your consent, we remove those cookies.",
      ],
    },
    {
      title: "Other parties",
      clauses: [
        "The fonts, the icons and the flags of the site come from hackmywebsite.ai itself. Your browser fetches no files from other parties for them.",
        "Payment goes through a payment page of Stripe. On that page, and on Stripe's invoice pages, Stripe sets cookies of its own, among other things to prevent fraud. Stripe's cookie policy applies there.",
        "Google Analytics is a service of Google Ireland Limited. After your consent your browser loads Google's script on the public pages and tells it which of those pages you view, with the campaign an advertisement added to the address. Pages of the portal and addresses of reports are never sent. Our privacy statement says what we use this for.",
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
