import type { LegalText } from "./types";

// Every cookie named here is one the code sets: the Auth.js session cookies (src/auth.ts), hmw_signin_to
// (src/app/login/page.tsx), hmw_signin (src/lib/sign-in-code.ts), hmw-locale (src/i18n/config.ts), hmw_package
// (src/app/start/route.ts) and the staff cookies (src/lib/staff-2fa.ts).
// The fonts, icons and flags are files of the site itself (src/lib/site-assets.ts) and the content security
// policy lets a page load from this site only (next.config.ts): keep the article on other parties true to that.
// Add a cookie to the code and it must be added here and in cookies.en.ts.
export const cookiesNl: LegalText = {
  title: "Cookieverklaring",
  summary:
    "Welke cookies hackmywebsite.ai plaatst en waarom. We gebruiken alleen cookies die nodig zijn om de site te laten werken: geen analytische cookies, geen advertenties en geen trackers.",
  articles: [
    {
      title: "Wie wij zijn",
      clauses: [
        "hackmywebsite.ai is een dienst van Nerd B.V., gevestigd in Almere en ingeschreven bij de Kamer van Koophandel onder nummer 97323284. In deze verklaring zijn 'wij' en 'ons' Nerd B.V.",
        "Deze verklaring gaat over de website hackmywebsite.ai en het klantportaal dat daarbij hoort. Wat wij verder met persoonsgegevens doen, staat in onze privacyverklaring.",
      ],
    },
    {
      title: "Wat een cookie is",
      clauses: [
        "Een cookie is een klein tekstbestand dat een website in je browser opslaat. Bij een volgend verzoek stuurt je browser het mee, zodat de website je herkent.",
        "Wij gebruiken geen andere technieken om je te volgen, zoals trackingpixels of het herkennen van je apparaat aan zijn kenmerken.",
      ],
    },
    {
      title: "De cookies die wij plaatsen",
      clauses: [
        {
          text: "Wij plaatsen uitsluitend functionele cookies. Zonder deze cookies kun je niet inloggen, of onthoudt de site je taal of je gekozen pakket niet.",
          table: {
            head: ["Cookie", "Waarvoor", "Hoe lang"],
            rows: [
              ["authjs.session-token", "Houdt je ingelogd in het portaal. De cookie is niet uit te lezen door scripts in de pagina.", "Maximaal 24 uur, of tot je uitlogt"],
              ["authjs.csrf-token", "Beschermt formulieren tegen verzoeken die niet van jou komen.", "Tot je de browser sluit"],
              ["authjs.callback-url", "Onthoudt naar welke pagina je terug moet nadat je bent ingelogd.", "Tot je de browser sluit"],
              ["hmw_signin_to", "Onthoudt het e-mailadres waarnaar wij je inlogmail hebben gestuurd, zodat de inlogpagina dat kan tonen en je code kan controleren.", "30 minuten"],
              ["hmw_signin", "Herkent de browser waarin je om de inlogmail hebt gevraagd, zodat de code uit die mail alleen daar werkt.", "30 minuten"],
              ["hmw-locale", "Onthoudt de taal die je in de taalkiezer hebt gekozen.", "1 jaar"],
              ["hmw_package", "Onthoudt het pakket dat je op de site hebt gekozen, zodat je het na het inloggen niet opnieuw hoeft te kiezen.", "Maximaal 7 dagen, of tot je de test bestelt"],
            ],
          },
        },
        "Op een beveiligde verbinding krijgen de eerste drie cookies het voorvoegsel '__Secure-' of '__Host-'. Het zijn dezelfde cookies.",
        "Medewerkers van Nerd B.V. krijgen bij het inloggen daarnaast cookies voor hun tweede inlogstap (hmw_2fa, hmw_2fa_setup en hmw_2fa_codes). Klanten krijgen deze cookies niet.",
      ],
    },
    {
      title: "Waarom wij geen toestemming vragen",
      clauses: [
        "Voor cookies die strikt nodig zijn om een dienst te leveren waar je zelf om vraagt, is volgens de Telecommunicatiewet geen toestemming nodig. Al onze cookies vallen daaronder. Daarom zie je bij ons geen cookiebanner.",
        "Mochten wij ooit cookies willen gebruiken waarvoor wel toestemming nodig is, dan vragen wij die eerst en passen wij deze verklaring aan.",
      ],
    },
    {
      title: "Andere partijen",
      clauses: [
        "De lettertypen, de pictogrammen en de vlaggetjes van de site komen van hackmywebsite.ai zelf. Je browser haalt daarvoor geen bestanden op bij andere partijen.",
        "Betalen gaat via een betaalpagina van Stripe. Op die pagina, en op de factuurpagina's van Stripe, plaatst Stripe eigen cookies, onder meer om fraude te voorkomen. Daarop is het cookiebeleid van Stripe van toepassing.",
      ],
    },
    {
      title: "Cookies verwijderen of blokkeren",
      clauses: [
        "Je kunt cookies in de instellingen van je browser verwijderen of blokkeren. Uitloggen verwijdert de sessie op al je apparaten.",
        "Blokkeer je onze cookies, dan kun je niet inloggen in het portaal en kiest de site de taal op basis van je browserinstelling.",
      ],
    },
    {
      title: "Wijzigingen en contact",
      clauses: [
        "Als de cookies op de site veranderen, passen wij deze verklaring aan. Bovenaan staat welke versie je leest en sinds wanneer die geldt.",
        "Vragen over cookies kun je mailen naar info@hackmywebsite.ai.",
      ],
    },
  ],
};
