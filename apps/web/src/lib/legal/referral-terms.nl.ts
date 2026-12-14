import type { LegalText } from "./types";

// De Nederlandse tekst van referral-terms.en.ts, artikel voor artikel. Wijk je af, wijk dan in beide af.
// De verwijzingsvoorwaarden staan in docs/REFERRAL-PLAN.md; de percentages en de toerekeningsregels
// hier moeten kloppen met src/lib/referrals.ts en docs/CLEAN-FEE-PER-PACKAGE.md.
export const referralTermsNl: LegalText = {
  title: "Verwijzingsvoorwaarden",
  summary:
    "De regels van het verwijzingsprogramma: wie kan deelnemen, hoe een nieuwe klant aan je wordt toegerekend, welke vergoeding je verdient en wanneer en hoe wij die uitbetalen.",
  preamble: [
    "Deze verwijzingsvoorwaarden gelden tussen Nerd B.V. en iedereen die Nerd toelaat tot zijn verwijzingsprogramma (een verwijzer). Zij staan naast de algemene voorwaarden: die blijven gelden voor elke test die een verwijzer of een aangebrachte klant bestelt.",
  ],
  articles: [
    {
      title: "Het programma",
      clauses: [
        "hackmywebsite.ai is een dienst van Nerd B.V., gevestigd in Almere en ingeschreven bij de Kamer van Koophandel onder nummer 97323284. Met 'wij' en 'ons' bedoelen wij Nerd B.V.",
        "Als verwijzer krijg je van ons een of meer persoonlijke links. Via een link kun je nieuwe klanten op hackmywebsite.ai wijzen. Voor elke nieuwe klant die via je link binnenkomt en een betaalde test bestelt, kun je onder deze voorwaarden een vergoeding verdienen.",
        "Verwijzers zijn zelfstandig. Een verwijzer is geen werknemer, agent of partner van Nerd en mag niet namens Nerd optreden of spreken.",
        "Wij mogen een deelname aan het programma weigeren of beëindigen, zonder reden op te geven, wanneer wij reden hebben om aan te nemen dat deze voorwaarden of de wet niet worden nageleefd.",
      ],
    },
    {
      title: "Hoe een nieuwe klant aan je wordt toegerekend",
      clauses: [
        "Een nieuwe klant wordt aan je toegerekend wanneer de bezoeker je link opent, een adres in de vorm hackmywebsite.ai/r/<code>, en daarna in dezelfde browser binnen 90 dagen een nieuw account aanmaakt. Je link plaatst daarvoor een first-party cookie (hmw_ref); de cookieverklaring en de privacyverklaring zeggen wat wij ermee doen.",
        "Toerekening gebeurt één keer, op het moment dat het account wordt aangemaakt. De eerste geldige link waarmee een account binnenkomt, telt. Elk account heeft hoogstens één verwijzer, en een latere link of een later bezoek verandert dat niet.",
        "Alleen nieuwe klanten tellen. Een account dat al bestond toen de link werd geopend, of dat eerder bestond, wordt nooit toegerekend. Is het e-mailadres van het account hetzelfde als het e-mailadres van de verwijzer, dan wordt het account ook niet toegerekend (zelfverwijzing).",
        "Een verwijzer mag ook klant zijn. Aankopen van het eigen account van de verwijzer, en tests die daaruit worden besteld, worden nooit aan die verwijzer toegerekend.",
        "Wij beslissen, met het oog op deze voorwaarden en onze gegevens, of een account aan een verwijzer wordt toegerekend. Constateren wij dat een link op een misleidende manier is gebruikt, of dat een account alleen is aangemaakt om een vergoeding te verdienen, dan mogen wij de vergoeding inhouden of ongeldig verklaren.",
      ],
    },
    {
      title: "Wat je verdient",
      clauses: [
        "Voor elke betaalde test van een toegerekend account die binnen de toerekeningsperiode wordt afgerekend, bedraagt de vergoeding 20% van de netto ontvangen omzet van die test, exclusief btw, naar beneden afgerond op hele centen.",
        "Netto ontvangen omzet is het bedrag dat voor de test daadwerkelijk in rekening is gebracht. Voor een test met een schoon resultaat is de netto ontvangen omzet de clean fee die wij van het pakket van die test houden, ook terwijl het krediet voor het schone resultaat nog wordt gecontroleerd of als het niet wordt toegepast: de vergoeding is dan 20% van de clean fee, en niet 20% van de prijs. Voor een test die vroegtijdig eindigt of die wordt gestopt terwijl hij loopt, is de netto ontvangen omzet het in rekening gebrachte werk, tot de prijs.",
        "Geen vergoeding is verschuldigd over een test die niets kost: een test die mislukt, eindigt zonder bruikbaar resultaat, wordt geannuleerd voordat hij start of wordt kwijtgescholden; ook niet over een opwaardering van tegoed of een andere betaling die geen test betreft. Is de netto ontvangen omzet nul, dan is de vergoeding nul.",
        "Wordt een betaling voor een test later terugbetaald, teruggedraaid of betwist, of wordt een krediet ingetrokken, dan mogen wij een vergoeding die nog niet is uitbetaald corrigeren of ongeldig verklaren.",
      ],
    },
    {
      title: "De toerekeningsperiode",
      clauses: [
        "De toerekeningsperiode is 12 kalendermaanden vanaf de eerste betaalde test van het toegerekende account. Die eerste betaalde test telt mee en start de periode. Een test die na die 12 maanden wordt afgerekend, levert geen vergoeding op, ook niet als de klant nog bestelt.",
        "Een test telt als betaald wanneer hij is afgerekend en de netto ontvangen omzet meer dan nul is.",
      ],
    },
    {
      title: "Uitbetalingen",
      clauses: [
        "Wij betalen één keer per maand uit. Wij betalen alleen uit wanneer er minstens €50 aan vergoedingen verschuldigd en onbetaald is. Vergoedingen onder dat bedrag blijven verschuldigd en worden met een latere maand uitgekeerd.",
        "Wij betalen handmatig uit, via een bankoverschrijving naar de gegevens die wij van je hebben gekregen, of op een andere manier die wij schriftelijk afspreken. Wij markeren de uitbetaling als betaald met de datum, de methode en een referentie; de betreffende vergoedingen staan daarna als betaald.",
        "Wij mogen een uitbetaling inhouden terwijl wij onderzoeken of een vergoeding aan deze voorwaarden voldoet, en terwijl een vergoeding wordt gecorrigeerd of ongeldig verklaard.",
        "Je bent zelf verantwoordelijk voor de belastingen en de administratie van je vergoeding. Ben je btw-plichtig, dan stuur je ons voor de uitbetaling een factuur of kwitantie zoals de wet vereist.",
        "Een uitbetaling die niet wordt opgehaald of die niet kan worden gedaan omdat de gegevens niet kloppen, blijft verschuldigd; wij nemen daarover contact met je op.",
      ],
    },
    {
      title: "Wanneer wij een vergoeding ongeldig verklaren of corrigeren",
      clauses: [
        "Wij mogen een vergoeding ongeldig verklaren, of een deelname beëindigen, wanneer de vergoeding is verdiend door schending van deze voorwaarden, spam, misleidende claims, nepaccounts of ander misbruik. Wij mogen dat ook doen wanneer een betaling voor de test wordt terugbetaald, teruggedraaid of betwist.",
        "Wij bewaren de gegevens van kliks, toerekeningen, vergoedingen en uitbetalingen om over het programma verantwoording af te leggen.",
      ],
    },
    {
      title: "Persoonsgegevens",
      clauses: [
        "Wij verwerken je naam en e-mailadres om het programma uit te voeren en je vergoeding uit te betalen. Wij bewaren ook de kliks op je links (met een gehasht IP-adres en het soort browser), de toerekening van accounts, de vergoedingen en de uitbetalingsgegevens. De privacyverklaring vertelt je waarom, op welke grondslag, hoe lang en welke rechten je hebt.",
        "Als verwijzer kun je het overzicht van je eigen kliks, aanmeldingen, betaalde tests, omzet en vergoedingen zien. Je mag de gegevens van aangebrachte klanten niet met derden delen.",
      ],
    },
    {
      title: "Wijzigingen, einde van het programma en toepasselijk recht",
      clauses: [
        "Wij mogen deze voorwaarden wijzigen of het programma beëindigen. Een wijziging geldt vanaf het moment dat wij haar op deze pagina publiceren; vergoedingen die al voor de wijziging zijn verdiend, worden uitgekeerd volgens de voorwaarden die golden toen ze werden verdiend, tenzij de wet of deze voorwaarden anders vereisen.",
        "Beide partijen mogen een deelname op elk moment beëindigen. Vergoedingen die voor het einde zijn verdiend, worden uitgekeerd wanneer aan de uitbetalingsvoorwaarden is voldaan. Een link kan op elk moment worden gedeactiveerd.",
        "Op deze voorwaarden is Nederlands recht van toepassing. Een geschil wordt voorgelegd aan de bevoegde rechter in Nederland, tenzij de wet anders vereist.",
        "De privacyverklaring en de cookieverklaring gelden ook voor het programma.",
      ],
    },
  ],
};
