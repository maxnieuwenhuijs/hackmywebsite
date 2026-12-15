import type { LegalText } from "./types";

// The data processing agreement (article 28 GDPR) for personal data on the tested website. The sub-processors in
// article 14 are the services the test pipeline calls (OrcaRouter for the agents, DeepSeek for the report text) and
// the host of the server; the measures in article 13 are the ones the code and the deployment have. Change one of
// those and change this text and data-processing.en.ts with it.
export const dataProcessingNl: LegalText = {
  title: "Verwerkersovereenkomst",
  summary:
    "De afspraken over persoonsgegevens die op de geteste website staan en die onze agents tijdens een test kunnen tegenkomen. De klant blijft daarvoor verantwoordelijk; wij verwerken ze alleen om de test uit te voeren.",
  preamble: [
    "Deze verwerkersovereenkomst is een overeenkomst als bedoeld in artikel 28 lid 3 van de Algemene Verordening Gegevensbescherming (AVG) tussen de Klant, als verwerkingsverantwoordelijke, en Nerd B.V. (hierna: Nerd), als verwerker. Zij is onderdeel van de Overeenkomst en komt tot stand doordat de Klant de Algemene voorwaarden aanvaardt. Een handtekening is daarvoor niet nodig.",
    "Begrippen met een hoofdletter hebben de betekenis die de Algemene voorwaarden eraan geven. Begrippen uit de AVG, zoals persoonsgegevens, verwerken, betrokkene en inbreuk in verband met persoonsgegevens, hebben de betekenis die de AVG eraan geeft.",
  ],
  articles: [
    {
      title: "Waarop deze overeenkomst van toepassing is",
      clauses: [
        "Deze verwerkersovereenkomst geldt voor de persoonsgegevens die Nerd in opdracht van de Klant verwerkt bij het uitvoeren van een Test: gegevens die op de Doelwebsite staan of die de Doelwebsite tijdens de Test prijsgeeft (hierna: Testgegevens).",
        "Zij geldt niet voor gegevens waarvoor Nerd zelf verwerkingsverantwoordelijke is, zoals de gegevens van het Account, van betalingen en van het bewijs dat een Test is toegestaan. Daarover gaat de Privacyverklaring.",
      ],
    },
    {
      title: "De verwerking",
      clauses: [
        "Doel: het uitvoeren van de Test die de Klant bestelt, het controleren van de bevindingen en het maken en afleveren van het Rapport.",
        "Aard: de Agents sturen verzoeken naar de Doelwebsite en lezen de antwoorden. Die antwoorden kunnen persoonsgegevens bevatten. Zij worden verwerkt door de Agents en de AI-modellen waarop die werken, voor zover nodig vastgelegd als bewijs van een bevinding, en in het Rapport gemaskeerd weergegeven.",
        "Soorten persoonsgegevens: de gegevens die de Doelwebsite bevat of prijsgeeft. Welke dat zijn weet Nerd niet vooraf. Het kan gaan om namen, contactgegevens, accountgegevens, bestel- en betaalgegevens en inhoud die gebruikers hebben geplaatst.",
        "Categorieën betrokkenen: de gebruikers, klanten, medewerkers en andere relaties van de Klant van wie gegevens op de Doelwebsite staan.",
        "Duur: de duur van de Test en de bewaartermijnen van artikel 10.",
        "Bevat de Doelwebsite bijzondere categorieën van persoonsgegevens, gegevens over strafrechtelijke veroordelingen of gegevens van kinderen, dan meldt de Klant dat aan Nerd voordat hij een Test bestelt. Nerd raadt in dat geval aan een testomgeving zonder echte gegevens te laten testen.",
      ],
    },
    {
      title: "Instructies van de Klant",
      clauses: [
        "Nerd verwerkt de Testgegevens uitsluitend op gedocumenteerde instructie van de Klant. De Overeenkomst, de bestelling van een Test en de Testmachtiging zijn die instructie.",
        "Moet Nerd op grond van een wettelijke bepaling Testgegevens op een andere manier verwerken, dan laat Nerd dat de Klant vooraf weten, tenzij de wet dat verbiedt.",
        "Nerd laat het de Klant weten als een instructie naar het oordeel van Nerd in strijd is met de AVG.",
        "Nerd instrueert de Agents om niet meer persoonsgegevens op te vragen dan nodig is om een kwetsbaarheid aan te tonen, om waar het kan met eigen testgegevens te werken en om persoonsgegevens in het bewijs en in het Rapport te maskeren.",
        "Nerd gebruikt de Testgegevens niet voor eigen doeleinden en niet om AI-modellen te trainen.",
      ],
    },
    {
      title: "Geheimhouding",
      clauses: [
        "Nerd houdt de Testgegevens geheim. De personen die onder verantwoordelijkheid van Nerd toegang kunnen hebben tot Testgegevens zijn tot geheimhouding verplicht.",
        "Deze plicht geldt niet voor zover Nerd op grond van de wet of een rechterlijk bevel gegevens moet verstrekken.",
      ],
    },
    {
      title: "Beveiliging",
      clauses: [
        "Nerd neemt passende technische en organisatorische maatregelen om de Testgegevens te beveiligen, rekening houdend met de stand van de techniek, de kosten en de risico's. De maatregelen bij het aangaan van deze overeenkomst staan in artikel 13.",
        "Nerd mag de maatregelen aanpassen, zolang het niveau van beveiliging daardoor niet lager wordt.",
      ],
    },
    {
      title: "Subverwerkers",
      clauses: [
        "De Klant geeft Nerd algemene toestemming om subverwerkers in te schakelen. De subverwerkers bij het aangaan van deze overeenkomst staan in artikel 14.",
        "Nerd legt aan elke subverwerker verplichtingen op die gelijkwaardig zijn aan die in deze verwerkersovereenkomst en blijft tegenover de Klant verantwoordelijk voor wat de subverwerker doet.",
        "Wil Nerd een subverwerker toevoegen of vervangen, dan maakt Nerd dat ten minste 14 dagen vooraf bekend door de lijst op deze pagina aan te passen en de Klant per e-mail of in het Portaal te informeren.",
        "De Klant kan binnen die 14 dagen op redelijke gronden bezwaar maken. Vinden partijen geen oplossing, dan kan de Klant de Overeenkomst opzeggen. Nerd betaalt in dat geval het gekochte en nog niet gebruikte Tegoed terug.",
      ],
    },
    {
      title: "Doorgifte buiten de Europese Economische Ruimte",
      clauses: [
        "Een deel van de subverwerkers in artikel 14 is gevestigd buiten de Europese Economische Ruimte. De Klant stemt in met doorgifte van Testgegevens aan die subverwerkers.",
        "Doorgifte naar een land zonder adequaatheidsbesluit van de Europese Commissie vindt alleen plaats op basis van een doorgiftemechanisme uit hoofdstuk V van de AVG, in de regel de standaardcontractbepalingen van de Europese Commissie.",
        "Wil de Klant niet dat Testgegevens buiten de Europese Economische Ruimte worden verwerkt, dan laat hij een testomgeving zonder echte persoonsgegevens testen of ziet hij af van de Test.",
      ],
    },
    {
      title: "Bijstand aan de Klant",
      clauses: [
        "Ontvangt Nerd een verzoek van een betrokkene dat over Testgegevens gaat, dan stuurt Nerd dat door naar de Klant en handelt Nerd het niet zelf af.",
        "Nerd helpt de Klant, voor zover dat redelijkerwijs mogelijk is en gelet op de aard van de verwerking, bij het beantwoorden van verzoeken van betrokkenen, bij een gegevensbeschermingseffectbeoordeling en bij overleg met de toezichthouder.",
        "Vraagt de bijstand meer dan van een verwerker redelijkerwijs zonder vergoeding mag worden verwacht, dan mag Nerd daarvoor redelijke kosten rekenen. Nerd meldt die kosten vooraf.",
      ],
    },
    {
      title: "Inbreuken in verband met persoonsgegevens",
      clauses: [
        "Nerd meldt een inbreuk in verband met Testgegevens bij Nerd of bij een subverwerker aan de Klant zonder onredelijke vertraging, en uiterlijk 48 uur nadat Nerd de inbreuk heeft ontdekt.",
        {
          text: "De melding bevat, voor zover bekend:",
          items: [
            "de aard van de inbreuk en, waar mogelijk, de categorieën en aantallen betrokkenen en gegevens;",
            "de waarschijnlijke gevolgen;",
            "de maatregelen die Nerd heeft genomen of voorstelt;",
            "bij wie de Klant terecht kan voor meer informatie.",
          ],
        },
        "De Klant beoordeelt zelf of hij de inbreuk moet melden aan de toezichthouder of aan betrokkenen, en doet die meldingen zelf.",
        "Een kwetsbaarheid die Nerd tijdens een Test in de Doelwebsite vindt, is een bevinding en geen inbreuk bij Nerd. Het is aan de Klant om te beoordelen of die kwetsbaarheid, of een eerder misbruik daarvan door anderen, voor hem een meldplichtige inbreuk is.",
      ],
    },
    {
      title: "Bewaren en wissen",
      clauses: [
        "De werkbestanden van een Test, zoals de ruwe antwoorden van de Doelwebsite en de werkaantekeningen van de Agents, bewaart Nerd niet langer dan nodig is om het Rapport te maken, te controleren en vragen daarover te beantwoorden, en ten hoogste 90 dagen na het einde van de Test.",
        "Het Rapport wordt versleuteld met de sleutel van de Klant bewaard. Nerd kan het niet lezen. Het Rapport en de lijst van bevindingen blijven in het Account beschikbaar tot 90 dagen na het einde van de Test, zodat de Klant ze kan raadplegen en er een volgende Test op kan baseren. Daarna wist Nerd ze automatisch.",
        "Vraagt de Klant om een Rapport of de bevindingen van een Test eerder te wissen, dan doet Nerd dat binnen 30 dagen.",
        "Bij verwijdering van het Account wist Nerd de Tests, de bevindingen en de Rapporten. Nerd bewaart daarna alleen wat de Privacyverklaring noemt, zoals het bewijs van de machtiging en de samenvatting van het scanverkeer. Die gegevens bevatten geen Testgegevens.",
        "Een wettelijke bewaarplicht gaat voor op dit artikel.",
      ],
    },
    {
      title: "Controle",
      clauses: [
        "Nerd geeft de Klant op verzoek de informatie die nodig is om aan te tonen dat Nerd deze verwerkersovereenkomst naleeft.",
        "Is die informatie redelijkerwijs niet genoeg, dan mag de Klant ten hoogste eenmaal per jaar een controle laten uitvoeren door een onafhankelijke deskundige die tot geheimhouding is verplicht. De Klant kondigt de controle ten minste 30 dagen vooraf aan en draagt de kosten ervan, ook de redelijke kosten van Nerd.",
        "De controle verstoort de dienstverlening niet meer dan nodig is en geeft geen toegang tot gegevens van andere klanten.",
      ],
    },
    {
      title: "Aansprakelijkheid en duur",
      clauses: [
        "De beperking van aansprakelijkheid uit de Algemene voorwaarden geldt ook voor deze verwerkersovereenkomst. Elke partij draagt de boetes die een toezichthouder aan haar oplegt.",
        "Deze verwerkersovereenkomst geldt zolang Nerd Testgegevens voor de Klant verwerkt.",
        "Wijkt deze verwerkersovereenkomst af van de Algemene voorwaarden, dan gaat voor het onderwerp persoonsgegevens deze verwerkersovereenkomst voor.",
      ],
    },
    {
      title: "Beveiligingsmaatregelen",
      clauses: [
        {
          text: "Bij het aangaan van deze overeenkomst gelden de volgende maatregelen:",
          items: [
            "Verbindingen met de site en het Portaal zijn versleuteld met TLS, en browsers worden verplicht die versleutelde verbinding te gebruiken.",
            "Het Rapport wordt versleuteld met een sleutel die in de browser van de Klant is gemaakt. De server bewaart alleen de versleutelde versie en de publieke sleutel.",
            "Inloglinks, aflevercodes en toegangstokens worden alleen als hash bewaard.",
            "Medewerkers hebben toegang op basis van hun rol en loggen in met een verplichte tweede factor. Voor handelingen met geld boven een drempelbedrag is een tweede medewerker nodig.",
            "Handelingen van medewerkers en het inzien van klantgegevens worden vastgelegd in een logboek.",
            "De systemen die Tests uitvoeren hebben geen toegang tot de klantendatabase en ontvangen geen gegevens over wie de Klant is.",
            "Het logboek van scanverkeer bevat geen inhoud van verzoeken, geen cookies en geen autorisatieheaders.",
            "Wachtwoorden, tokens, sleutels en e-mailadressen worden in het Rapport gemaskeerd, en ook voordat bevindingen naar het model gaan dat de tekst van het Rapport schrijft.",
            "Verzoeken worden begrensd om misbruik van inlog-, afleverings- en bestelfuncties tegen te gaan.",
            "Van de database worden back-ups gemaakt, die 14 dagen worden bewaard.",
          ],
        },
      ],
    },
    {
      title: "Subverwerkers",
      clauses: [
        {
          text: "Bij het aangaan van deze overeenkomst schakelt Nerd de volgende subverwerkers in voor Testgegevens:",
          table: {
            head: ["Subverwerker", "Taak", "Welke Testgegevens", "Vestigingsland"],
            rows: [
              ["LeaseWeb Netherlands B.V.", "De server waarop het Portaal, de bevindingen en de versleutelde Rapporten staan", "De bevindingen en het versleutelde Rapport", "Nederland"],
              ["Continuum AI Pte. Ltd. (OrcaRouter)", "De AI-modellen waarop de Agents werken", "De antwoorden van de Doelwebsite die een Agent tijdens de Test verwerkt", "Singapore"],
              ["Hangzhou DeepSeek Artificial Intelligence Co., Ltd. (DeepSeek)", "Het AI-model dat de tekst van het Rapport schrijft", "De bevindingen, nadat e-mailadressen, sleutels en tokens daarin zijn gemaskeerd", "China"],
            ],
          },
        },
        "OrcaRouter kan verzoeken doorsturen naar de aanbieder van het gekozen model. Die aanbieder verwerkt de gegevens dan onder verantwoordelijkheid van OrcaRouter.",
      ],
    },
  ],
};
