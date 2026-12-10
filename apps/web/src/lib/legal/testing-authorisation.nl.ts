import type { LegalText } from "./types";

// The permission that makes a test lawful, and the rules the agents work under. What article 4 says of each package
// must be true of src/lib/packages.ts and of the briefs in swarm.mjs (Quick scan: GET, HEAD and OPTIONS only;
// Pentest: no requests that change stored data; Deep: own test objects, reverted). The scope in article 3 is the
// scope of an ownership proof (src/lib/verification-core.ts: the exact host and its www form). Change one of those
// and change this text and testing-authorisation.en.ts with it.
export const testingAuthorisationNl: LegalText = {
  title: "Testmachtiging en spelregels",
  summary:
    "De toestemming die je ons bij elke test geeft om je website aan te vallen, en de regels waaraan onze agents zich houden: wat binnen de test valt, wat zij doen en wat zij nooit doen.",
  preamble: [
    "Wie zonder toestemming een website binnendringt, pleegt een strafbaar feit. Deze testmachtiging is die toestemming. De Klant geeft haar bij elke bestelling van een Test, door de verklaring bij de bestelling te aanvaarden. Zij is onderdeel van de Overeenkomst.",
    "Begrippen met een hoofdletter hebben de betekenis die de Algemene voorwaarden eraan geven.",
  ],
  articles: [
    {
      title: "De machtiging",
      clauses: [
        "Door een Test te bestellen geeft de Klant aan Nerd toestemming om de beveiliging van de Doelwebsite te testen met Agents, binnen het Pakket dat de Klant kiest en binnen de grenzen van dit document.",
        {
          text: "De toestemming omvat, voor zover het Pakket dat toelaat:",
          items: [
            "het benaderen en in kaart brengen van de Doelwebsite, ook van onderdelen die niet voor het publiek bedoeld zijn;",
            "het proberen te omzeilen, misleiden of doorbreken van beveiligingsmaatregelen, zoals inlog, toegangscontrole en invoercontrole;",
            "het gebruiken van een gevonden kwetsbaarheid, voor zover dat nodig is om aan te tonen dat zij bestaat en wat de gevolgen zijn;",
            "het inzien en vastleggen van gegevens, voor zover dat nodig is als bewijs van een bevinding;",
            "het aanmaken, wijzigen en verwijderen van eigen testobjecten, alleen in een Pakket waarin dat is toegestaan en alleen met de uitdrukkelijke extra toestemming die de Klant daarvoor bij de bestelling geeft.",
          ],
        },
        "De toestemming geldt voor Nerd, voor zijn bestuurders en medewerkers, voor de Agents en voor de derden die Nerd bij de Test inschakelt.",
        "De toestemming geldt vanaf de bestelling tot de Test is afgerond, met inbegrip van het controleren van bevindingen.",
        "Handelingen die binnen deze toestemming vallen, zijn tegenover de Klant niet wederrechtelijk. De Klant stelt Nerd en de personen uit lid 3 daarvoor niet aansprakelijk en doet daarvan geen aangifte.",
      ],
    },
    {
      title: "Wie de machtiging geeft",
      clauses: [
        "De Klant verklaart dat hij de eigenaar of rechthebbende van de Doelwebsite is, of dat hij door de eigenaar of rechthebbende is gemachtigd om deze toestemming te geven.",
        "Wie de Test voor een organisatie bestelt, verklaart dat hij bevoegd is die organisatie te vertegenwoordigen.",
        "Bestelt de Klant een Test van de website van een ander, bijvoorbeeld als bureau voor een opdrachtgever, dan heeft de Klant een schriftelijke machtiging van die ander. De Klant geeft die machtiging op eerste verzoek aan Nerd.",
        "De Klant verklaart dat hij de toestemming heeft van derden van wie systemen bij de Doelwebsite betrokken zijn, zoals de hostingprovider, de cloudleverancier en het contentnetwerk, voor zover hun voorwaarden die toestemming voor een beveiligingstest eisen.",
        "Nerd mag om aanvullend bewijs vragen en mag een Test weigeren zolang dat bewijs ontbreekt.",
      ],
    },
    {
      title: "Waarop de machtiging ziet",
      clauses: [
        "De toestemming ziet op de Doelwebsite: de exacte domeinnaam waarvan de zeggenschap in het Portaal is vastgesteld en de www-variant daarvan, met alle pagina's, functies, koppelingen en bestanden die op dat adres bereikbaar zijn.",
        "Andere subdomeinen, andere domeinnamen en andere systemen vallen er niet onder. De Klant voegt die apart toe en bestelt daarvoor een eigen Test.",
        "Nerd instrueert de Agents om binnen de Doelwebsite te blijven. Een website laadt vaak onderdelen van andere adressen en stuurt verzoeken door naar achterliggende systemen. De Agents mogen zulke onderdelen ophalen zoals de browser van een bezoeker dat doet en mogen vastleggen wat zij daarbij zien. Een verzoek aan de Doelwebsite kan door de Doelwebsite zelf worden doorgestuurd naar een ander systeem. De toestemming van de Klant ziet ook op die verbonden systemen, voor zover zij de Doelwebsite bedienen.",
        "Wijst de domeinnaam tijdens de Test naar een ander systeem dan bij de bestelling, dan blijft dat voor rekening van de Klant.",
      ],
    },
    {
      title: "Wat de Agents doen",
      clauses: [
        "Snelle scan: de Agents brengen de pagina's, routes en koppelingen van de Doelwebsite in kaart en doen lichte controles van toegangscontrole en invoerverwerking. Zij sturen alleen lezende verzoeken. Er wordt niets misbruikt en niets op de Doelwebsite gewijzigd.",
        "Pentest: de Agents testen actief de toegangscontrole, invoerverwerking, sessies, koppelingen en bedrijfslogica van de Doelwebsite. Zij proberen onder meer toegang te krijgen tot wat afgeschermd hoort te zijn, opdrachten of code in te voeren waar gegevens worden verwacht, en sessies en tokens te vervalsen. Zij sturen geen verzoeken die bedoeld zijn om opgeslagen gegevens te wijzigen.",
        "Deep: als de Pentest. Daarnaast mogen de Agents de gevolgen van een kwetsbaarheid aantonen op testobjecten die zij zelf aanmaken. Zij wijzigen alleen die eigen testobjecten en draaien de wijzigingen terug. Dit gebeurt alleen met de uitdrukkelijke extra toestemming van de Klant bij de bestelling.",
        {
          text: "In elk Pakket kunnen de Agents, binnen de grenzen van dat Pakket, onder meer:",
          items: [
            "geautomatiseerde hulpmiddelen gebruiken die bekende kwetsbaarheden opsporen;",
            "verzoeken sturen met gewijzigde, vervalste of onverwachte inhoud;",
            "zoeken naar bestanden, back-ups, instellingen en beheerpagina's die niet openbaar horen te zijn;",
            "de inlog testen met een beperkt aantal pogingen, zonder gericht accounts te blokkeren;",
            "de instellingen van de domeinnaam en van e-mail controleren.",
          ],
        },
        "Wat een Pakket precies inhoudt, staat op de site op het moment van bestellen. Die omschrijving gaat voor op dit artikel.",
      ],
    },
    {
      title: "Wat de Agents niet doen",
      clauses: [
        {
          text: "Nerd instrueert de Agents om het volgende nooit te doen:",
          items: [
            "de Doelwebsite onbereikbaar maken of overbelasten: geen denial-of-service en geen volumetests;",
            "bestaande gegevens van de Klant of van zijn gebruikers wijzigen of verwijderen;",
            "meer gegevens opvragen dan nodig is om een bevinding aan te tonen, of gegevens voor iets anders gebruiken dan de Test;",
            "mensen misleiden, zoals met phishing of andere vormen van social engineering;",
            "bezoekers of gebruikers van de Doelwebsite aanvallen of kwaadaardige code voor hen achterlaten;",
            "blijvende toegang, achterdeuren of andere kwaadaardige programmatuur achterlaten;",
            "systemen aanvallen die buiten de Doelwebsite vallen.",
          ],
        },
        "Deze instructies zijn een beschrijving van hoe Nerd de Test inricht. Zij zijn geen garantie. Artikel 7 van de Algemene voorwaarden blijft van toepassing.",
      ],
    },
    {
      title: "Herkenbaar testverkeer",
      clauses: [
        "Het testverkeer komt van de scanneradressen die Nerd publiceert op de pagina voor het melden van misbruik, en is herkenbaar aan de naam van de scanner in elk verzoek.",
        "De Klant mag die adressen in zijn beveiliging doorlaten, zodat de Test meer kan zien. Houdt de beveiliging van de Klant het testverkeer tegen, dan kan de Test minder vinden. Dat is geen tekortkoming van Nerd.",
        "Nerd houdt van elke Test een logboek bij van de verzoeken die de scanner heeft gedaan. Daarin staan geen inhoud van verzoeken, geen cookies en geen autorisatieheaders.",
      ],
    },
    {
      title: "Voorbereiding door de Klant",
      clauses: [
        {
          text: "Voordat de Klant een Test bestelt, zorgt hij voor:",
          items: [
            "een recente en geteste back-up van de Doelwebsite en de gegevens daarop;",
            "het informeren van zijn beheerders, zijn beveiligingsdienst en zijn hostingprovider, zodat het testverkeer niet voor een echte aanval wordt aangezien;",
            "een moment waarop een verstoring van de Doelwebsite aanvaardbaar is;",
            "iemand die tijdens de Test bereikbaar is en de Test kan stoppen.",
          ],
        },
        "Bevat de Doelwebsite onderdelen die bijzonder kwetsbaar zijn of waar een fout grote gevolgen heeft, dan meldt de Klant dat vooraf aan Nerd of laat hij een testomgeving testen.",
      ],
    },
    {
      title: "Stoppen",
      clauses: [
        "De Klant kan de toestemming voor een Test op elk moment intrekken door de Test in het Portaal te stoppen. De Agents stoppen dan zo snel als redelijkerwijs mogelijk is, in de regel binnen ongeveer tien minuten.",
        "Het intrekken werkt niet terug: wat tot dat moment is gedaan, blijft onder de toestemming vallen.",
        "Nerd mag een Test altijd stoppen, zoals de Algemene voorwaarden beschrijven.",
        "In een noodgeval bereikt de Klant Nerd via het e-mailadres en het telefoonnummer op de pagina voor het melden van misbruik.",
      ],
    },
    {
      title: "Wat na de Test kan achterblijven",
      clauses: [
        "Testobjecten die de Agents in een Deep-test aanmaken, zijn herkenbaar aan hun naam. Het Rapport noemt elke wijziging en of die is teruggedraaid. Wat is achtergebleven, verwijdert de Klant zelf.",
        "In de logbestanden en bewakingssystemen van de Klant blijven de sporen van de Test staan.",
        "Gevonden inloggegevens, sleutels en tokens gebruikt Nerd alleen om aan te tonen dat zij werken, en alleen op de Doelwebsite. De Klant vervangt ze na de Test.",
      ],
    },
    {
      title: "Bijzondere vondsten",
      clauses: [
        "Voor persoonsgegevens die de Agents tijdens de Test tegenkomen geldt de Verwerkersovereenkomst.",
        "Ziet Nerd tijdens een Test aanwijzingen dat de Doelwebsite al door anderen is binnengedrongen, dan meldt Nerd dat in het Rapport of eerder. Nerd is niet verplicht daarnaar te zoeken en bewaakt de Doelwebsite niet.",
        "Is Nerd op grond van de wet verplicht een vondst te melden aan een bevoegde instantie, dan doet Nerd dat.",
      ],
    },
    {
      title: "Vastlegging",
      clauses: [
        "Nerd legt bij elke Test vast: de verklaring die de Klant heeft aanvaard, met de versie en een controlegetal van de tekst, het moment, het Account, het IP-adres en de browser van het verzoek, en het bewijs van zeggenschap over de Doelwebsite.",
        "Nerd bewaart deze vastlegging zoals de Privacyverklaring beschrijft, ook nadat het Account is verwijderd, en mag haar gebruiken en delen zoals artikel 12 van de Algemene voorwaarden beschrijft.",
        "De vastlegging van Nerd levert volledig bewijs op van de gegeven toestemming, tenzij de Klant het tegendeel bewijst.",
      ],
    },
    {
      title: "Aansprakelijkheid en vrijwaring",
      clauses: [
        "De risico's van een Test staan in artikel 7 van de Algemene voorwaarden. De aansprakelijkheid van Nerd is beperkt zoals artikel 16 van de Algemene voorwaarden bepaalt.",
        "De Klant vrijwaart Nerd zoals artikel 17 van de Algemene voorwaarden bepaalt, in het bijzonder voor het geval dat de Klant niet bevoegd was deze toestemming te geven of een vereiste toestemming van een derde ontbrak.",
      ],
    },
  ],
};
