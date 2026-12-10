import type { LegalText } from "./types";

// For visitors who are not (yet) customers: what the site, its examples and the sample report are and are not.
// Keep disclaimer.en.ts the same article by article.
export const disclaimerNl: LegalText = {
  title: "Disclaimer",
  summary:
    "Waarvoor de informatie op deze website, de voorbeelden en het voorbeeldrapport wel en niet bedoeld zijn. Voor klanten gelden daarnaast de algemene voorwaarden.",
  articles: [
    {
      title: "Informatie op deze website",
      clauses: [
        "Nerd B.V. (hierna: Nerd) stelt de informatie op hackmywebsite.ai met zorg samen. Toch kan informatie onvolledig, verouderd of onjuist zijn. Aan de inhoud van de website kunnen geen rechten worden ontleend.",
        "De informatie is algemeen van aard. Zij is geen advies over de beveiliging van een bepaalde website en geen juridisch advies.",
        "Prijzen en omschrijvingen van pakketten op de website kunnen wijzigen. Voor een test gelden de prijs en de omschrijving die bij de bestelling worden getoond.",
      ],
    },
    {
      title: "Voorbeelden en het voorbeeldrapport",
      clauses: [
        "Het voorbeeldrapport, de animaties en de andere voorbeelden op de website laten zien hoe de dienst werkt. Het voorbeeldrapport komt van een test van een eigen testapplicatie van Nerd, met kunstmatige gegevens.",
        "Wat een test van een andere website oplevert, hangt af van die website. De voorbeelden zijn geen toezegging over het resultaat, de duur of de omvang van een test.",
      ],
    },
    {
      title: "Geen garantie op veiligheid",
      clauses: [
        "Een beveiligingstest is een momentopname en vindt niet gegarandeerd elke kwetsbaarheid. Dat een test niets vindt, betekent niet dat een website veilig is.",
        "Een rapport van hackmywebsite.ai is geen certificaat en geen verklaring dat een website aan een wet of norm voldoet.",
      ],
    },
    {
      title: "Websites en diensten van anderen",
      clauses: [
        "De website kan verwijzen naar websites en diensten van anderen. Nerd heeft daarop geen invloed en is niet verantwoordelijk voor hun inhoud, beschikbaarheid of omgang met gegevens.",
      ],
    },
    {
      title: "Intellectuele eigendom",
      clauses: [
        "De teksten, het ontwerp, het logo, de beelden en de programmatuur van de website zijn van Nerd of zijn licentiegevers. Overnemen of hergebruiken mag alleen met voorafgaande toestemming van Nerd, behalve voor zover de wet het toestaat.",
      ],
    },
    {
      title: "Aansprakelijkheid",
      clauses: [
        "Nerd is niet aansprakelijk voor schade door het gebruik van de website of door het vertrouwen op de informatie die erop staat, behalve bij opzet of bewuste roekeloosheid van Nerd.",
        "Voor klanten gelden de algemene voorwaarden, de testmachtiging, de gebruiksregels en de verwerkersovereenkomst. Die gaan voor op deze disclaimer.",
      ],
    },
    {
      title: "Toepasselijk recht",
      clauses: ["Op het gebruik van deze website is Nederlands recht van toepassing."],
    },
  ],
};
