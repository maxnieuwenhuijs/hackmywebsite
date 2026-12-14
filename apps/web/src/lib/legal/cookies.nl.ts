import type { LegalText } from "./types";

// Every cookie named here is one the code sets: the Auth.js session cookies (src/auth.ts), hmw_signin_to
// (src/app/login/page.tsx), hmw_signin (src/lib/sign-in-code.ts), hmw-locale (src/i18n/config.ts), hmw_package
// (src/app/start/route.ts), the staff cookies (src/lib/staff-2fa.ts), hmw_ref (src/app/r/[code] and
// src/lib/referrals.ts: the referral link code, 90 days, set only when a referral link is opened), and
// hmw_consent and hmw_origin (src/lib/consent.ts, set by src/components/consent.tsx). _ga and _ga_<code> are
// set by the Google tag, which that component loads only after a yes.
// The fonts, icons and flags are files of the site itself (src/lib/site-assets.ts). The content security
// policy lets a page load from this site and from Google Analytics only (next.config.ts): keep the article on
// other parties true to that.
// Add a cookie to the code and it must be added here and in cookies.en.ts.
export const cookiesNl: LegalText = {
  title: "Cookieverklaring",
  summary:
    "Welke cookies hackmywebsite.ai plaatst en waarom. De site heeft een paar cookies nodig om te werken. Cookies voor statistieken plaatsen wij alleen nadat je daarmee akkoord bent gegaan.",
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
        "Buiten de cookies die hier staan gebruiken wij geen technieken om je te volgen, zoals het herkennen van je apparaat aan zijn kenmerken.",
      ],
    },
    {
      title: "De cookies die wij plaatsen",
      clauses: [
        {
          text: "Functionele cookies plaatsen wij altijd. Zonder deze cookies kun je niet inloggen, onthoudt de site je taal, je gekozen pakket of je antwoord over cookies niet, en kan een nieuw account niet worden gekoppeld aan de verwijzer via wiens link je kwam.",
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
              ["hmw_consent", "Onthoudt je antwoord op de vraag over cookies voor statistieken, zodat wij die één keer stellen.", "6 maanden"],
              ["hmw_ref", "Onthoudt via welke verwijzingslink je kwam. Maak je in deze browser een nieuw account aan, dan wordt dat account aan de verwijzer (de persoon van wie je de link opende) toegerekend en krijgt die de afgesproken verwijzingsvergoeding. De cookie bevat de code van de link, niet wie je bent. Wij plaatsen hem alleen als je een verwijzingslink opent (een adres in de vorm hackmywebsite.ai/r/...), en gebruiken hem niet voor advertenties.", "90 dagen"],
            ],
          },
        },
        {
          text: "Cookies voor statistieken plaatsen wij alleen nadat je ja hebt gezegd op de vraag op de openbare pagina's. Daarmee zien wij hoeveel bezoekers de site heeft, welke pagina's zij lezen en via welke advertentie of site zij kwamen.",
          table: {
            head: ["Cookie", "Waarvoor", "Hoe lang"],
            rows: [
              ["hmw_origin", "Onthoudt via welke advertentie of site je bij ons kwam, zodat wij zien welke daarvan tot een aanmelding leidt. Er staat de naam van de campagne of de site in, niet wie je bent.", "30 dagen"],
              ["_ga", "Google Analytics: houdt de bezoeken van de ene browser uit elkaar van die van een andere.", "2 jaar"],
              ["_ga_ gevolgd door een code", "Google Analytics: houdt de stand van je bezoek bij, zodat pagina's die je bekijkt bij één bezoek horen.", "2 jaar"],
            ],
          },
        },
        "Op een beveiligde verbinding krijgen de eerste drie cookies het voorvoegsel '__Secure-' of '__Host-'. Het zijn dezelfde cookies.",
        "Medewerkers van Nerd B.V. krijgen bij het inloggen daarnaast cookies voor hun tweede inlogstap (hmw_2fa, hmw_2fa_setup en hmw_2fa_codes). Klanten krijgen deze cookies niet.",
      ],
    },
    {
      title: "Wanneer wij toestemming vragen",
      clauses: [
        "Voor cookies die strikt nodig zijn om een dienst te leveren waar je zelf om vraagt, is volgens de Telecommunicatiewet geen toestemming nodig. Onze functionele cookies vallen daaronder. De cookie hmw_ref is in die zin functioneel: wij plaatsen hem alleen als je een verwijzingslink opent, en alleen om een nieuw account aan de verwijzer toe te rekenen.",
        "Voor de cookies voor statistieken vragen wij eerst je toestemming, met een vraag onder aan de openbare pagina's. Ja en nee zijn elk één klik. Tot je ja zegt, wordt er niets van Google Analytics geladen en worden die cookies niet geplaatst. Je kunt je antwoord altijd wijzigen met 'Cookie-instellingen' onder aan elke pagina. Trek je je toestemming in, dan verwijderen wij die cookies.",
      ],
    },
    {
      title: "Andere partijen",
      clauses: [
        "De lettertypen, de pictogrammen en de vlaggetjes van de site komen van hackmywebsite.ai zelf. Je browser haalt daarvoor geen bestanden op bij andere partijen.",
        "Betalen gaat via een betaalpagina van Stripe. Op die pagina, en op de factuurpagina's van Stripe, plaatst Stripe eigen cookies, onder meer om fraude te voorkomen. Daarop is het cookiebeleid van Stripe van toepassing.",
        "Google Analytics is een dienst van Google Ireland Limited. Na je toestemming laadt je browser op de openbare pagina's het script van Google en geeft daaraan door welke van die pagina's je bekijkt, met de campagne die een advertentie aan het adres toevoegde. Pagina's van het portaal en adressen van rapporten worden nooit doorgegeven. In onze privacyverklaring staat waarvoor wij dit gebruiken.",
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
