import type { LegalText } from "./types";

// The rules of use. Article 1.4 names the targets the code refuses (checkHost in src/lib/verification-core.ts:
// government and military hosts, public and platform suffixes, private addresses). Change that list and change
// this text and acceptable-use.en.ts with it.
export const acceptableUseNl: LegalText = {
  title: "Gebruiksregels",
  summary:
    "Wat je met hackmywebsite.ai wel en niet mag doen. In het kort: je laat alleen testen wat van jou is of waarvoor je toestemming hebt, en je gebruikt de dienst en de resultaten niet om anderen te schaden.",
  preamble: [
    "Deze gebruiksregels zijn onderdeel van de Overeenkomst. Begrippen met een hoofdletter hebben de betekenis die de Algemene voorwaarden eraan geven.",
  ],
  articles: [
    {
      title: "Alleen testen wat je mag laten testen",
      clauses: [
        "De Klant laat alleen een Doelwebsite testen waarvan hij de eigenaar of rechthebbende is, of waarvoor hij een schriftelijke machtiging van de eigenaar of rechthebbende heeft.",
        {
          text: "De Klant verkrijgt het bewijs van zeggenschap over een domein op een eerlijke manier. Het is verboden om:",
          items: [
            "een DNS-record, bestand of metatag te plaatsen op een domein of website waarover de Klant geen zeggenschap hoort te hebben, bijvoorbeeld via een kwetsbaarheid, een overgenomen account of een upload- of reactiefunctie;",
            "een code te gebruiken uit een mailbox waartoe de Klant niet bevoegd toegang heeft;",
            "een machtiging te uploaden die vals is, die is gewijzigd, of die is ondertekend door iemand die daartoe niet bevoegd is;",
            "Nerd op een andere manier te misleiden over wie de Klant is of waartoe hij bevoegd is.",
          ],
        },
        "De Klant laat een domeinnaam tijdens een Test niet naar een systeem van een ander wijzen, en stuurt testverkeer niet door naar systemen van anderen.",
        "Nerd weigert bepaalde doelen, zoals websites van overheid en krijgsmacht, adressen op gedeelde platforms waar de Klant alleen een onderdeel van huurt, en adressen in afgeschermde netwerken. De Klant probeert zo'n weigering niet te omzeilen. Wie een bijzonder doel wil laten testen, neemt eerst contact op met Nerd.",
        "Staat de Doelwebsite op infrastructuur die de Klant met anderen deelt, dan laat de Klant alleen testen als de beheerder van die infrastructuur dat toestaat.",
      ],
    },
    {
      title: "Geen misbruik van de Dienst",
      clauses: [
        {
          text: "De Klant gebruikt de Dienst niet om:",
          items: [
            "een website of systeem van een ander aan te vallen, te verstoren of te verkennen;",
            "zwakke plekken te vinden bij een concurrent, een tegenpartij of een andere derde;",
            "een strafbaar feit voor te bereiden, te plegen of te verhullen;",
            "iemand lastig te vallen of te intimideren.",
          ],
        },
        {
          text: "De Klant laat de Dienst zelf met rust. Het is verboden om:",
          items: [
            "begrenzingen, blokkades of andere maatregelen van Nerd te omzeilen, bijvoorbeeld met extra accounts;",
            "toegang te zoeken tot gegevens van andere klanten of tot systemen van Nerd waarvoor de Klant geen toegang heeft gekregen;",
            "de Agents te misleiden of te manipuleren, bijvoorbeeld met tekst op de Doelwebsite die bedoeld is om hun instructies te veranderen;",
            "het Portaal te overbelasten of geautomatiseerd te bevragen op een manier waarvoor het niet is bedoeld.",
          ],
        },
        "De Dienst is bedoeld voor zakelijk gebruik. De Klant gebruikt de Dienst niet als consument.",
      ],
    },
    {
      title: "Gebruik van de resultaten",
      clauses: [
        "De Klant gebruikt het Rapport en de bevindingen om de Doelwebsite veiliger te maken, en niet om een ander te schaden.",
        "Betreft een bevinding een kwetsbaarheid in een product of dienst van een derde, zoals een softwarepakket of een plug-in, dan meldt de Klant die eerst vertrouwelijk aan die derde en geeft hij die een redelijke tijd om haar te verhelpen voordat hij er iets over openbaar maakt.",
        "De Klant presenteert het Rapport niet als een certificaat, een keurmerk of een garantie van Nerd, en past het Rapport niet aan op een manier die de inhoud vertekent.",
      ],
    },
    {
      title: "Testen voor een opdrachtgever",
      clauses: [
        "Een bureau, een ontwikkelaar of een beheerder mag een Test bestellen voor de website van een opdrachtgever, als de opdrachtgever daarvoor een schriftelijke machtiging heeft gegeven of zelf het bewijs van zeggenschap plaatst.",
        "De Klant blijft tegenover Nerd de contractpartij en is verantwoordelijk voor de Test. De Klant zorgt ervoor dat de opdrachtgever de Testmachtiging kent en ermee instemt.",
        "De Klant biedt de Dienst niet onder eigen naam aan zonder Schriftelijke toestemming van Nerd.",
      ],
    },
    {
      title: "Zorg voor het Account",
      clauses: [
        "De Klant houdt de toegang tot het Account en tot het e-mailadres van het Account veilig en deelt inloglinks en codes niet met onbevoegden.",
        "De Klant geeft juiste gegevens op en gebruikt geen valse naam of valse bedrijfsgegevens.",
      ],
    },
    {
      title: "Meewerken en melden",
      clauses: [
        "De Klant werkt mee als Nerd een melding van een derde onderzoekt, en geeft op verzoek het bewijs dat hij bevoegd was.",
        "Merkt de Klant dat zijn Account is misbruikt, of dat een Test iets raakt wat er niet onder hoort te vallen, dan stopt hij de Test en meldt hij dat direct aan Nerd.",
      ],
    },
    {
      title: "Wat Nerd bij een overtreding doet",
      clauses: [
        {
          text: "Bij een overtreding van deze regels, of een gegrond vermoeden daarvan, mag Nerd zonder waarschuwing vooraf:",
          items: [
            "lopende en wachtende Tests stoppen;",
            "het Account of een domein blokkeren;",
            "een afgeleverd Rapport intrekken;",
            "de Overeenkomst beëindigen;",
            "de rechthebbende van het geteste systeem en bevoegde instanties informeren en daarbij de gegevens van het Account en de Test delen.",
          ],
        },
        "De Klant is aansprakelijk voor de schade die Nerd en derden door de overtreding lijden. Artikel 17 van de Algemene voorwaarden is van toepassing.",
      ],
    },
  ],
};
