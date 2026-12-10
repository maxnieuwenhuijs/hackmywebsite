import type { LegalText } from "./types";

// The general terms and conditions. What they say about money must be true of the code: the hold and the charge
// (src/lib/pricing.ts, src/lib/wallet.ts), the clean result, the validity of credit (CREDIT_EXPIRY_DAYS), the refund
// at deletion (src/lib/account-deletion-core.ts) and the 48-hour report code (src/lib/report-delivery.ts). No price
// is named here on purpose: the price that counts is the one shown when a test is ordered.
//
// Other documents refer to articles of this one by number (liability: article 16, indemnity: article 17). Add or
// move an article and check those references, and keep terms.en.ts the same article by article.
export const termsNl: LegalText = {
  title: "Algemene voorwaarden",
  summary:
    "De afspraken tussen jou als klant en Nerd B.V. over het gebruik van hackmywebsite.ai: wat wij leveren, wat jij garandeert, wat een test kost, waarvoor wij wel en niet aansprakelijk zijn en welk recht geldt.",
  preamble: [
    "hackmywebsite.ai is een dienst van Nerd B.V., gevestigd in Almere, ingeschreven bij de Kamer van Koophandel onder nummer 97323284, btw-nummer NL864514888B01. Je bereikt ons via info@hackmywebsite.ai en (+31) 6 10 71 26 55.",
    "Een beveiligingstest is een aanval op een website, uitgevoerd met toestemming. Zonder die toestemming is het een strafbaar feit. Deze voorwaarden leggen daarom vast wie de toestemming geeft, wie waarvoor instaat en wie welk risico draagt. Lees vooral de artikelen 6, 7, 8, 16 en 17.",
  ],
  articles: [
    {
      title: "Begrippen",
      clauses: [
        {
          text: "In deze voorwaarden en in de documenten die erbij horen betekent:",
          items: [
            "Nerd: Nerd B.V., ook handelend onder de naam hackmywebsite.ai.",
            "Klant: de natuurlijke persoon of rechtspersoon die handelt in de uitoefening van een beroep of bedrijf en die een Account aanmaakt of de Dienst gebruikt.",
            "Dienst: het geautomatiseerd testen van de beveiliging van websites met Agents, het Portaal en het Rapport.",
            "Account: de persoonlijke toegang van de Klant tot het Portaal.",
            "Portaal: de beveiligde omgeving op hackmywebsite.ai waarin de Klant domeinen toevoegt, Tests bestelt en volgt en Rapporten ontvangt.",
            "Doelwebsite: de domeinnaam die de Klant in het Portaal heeft toegevoegd en waarvan de zeggenschap is vastgesteld, met de www-variant daarvan, en alles wat op dat adres bereikbaar is.",
            "Test: een beveiligingstest van een Doelwebsite in het Pakket dat de Klant kiest.",
            "Pakket: een van de soorten Tests die Nerd aanbiedt, zoals omschreven op de site op het moment van bestellen.",
            "Agents: de geautomatiseerde, door kunstmatige intelligentie aangestuurde systemen waarmee Nerd een Test uitvoert.",
            "Rapport: het verslag van de bevindingen van een Test.",
            "Tegoed: het vooruitbetaalde saldo van de Klant in het Portaal.",
            "Testmachtiging: het document 'Testmachtiging en spelregels'.",
            "Gebruiksregels: het document 'Gebruiksregels'.",
            "Verwerkersovereenkomst: het document 'Verwerkersovereenkomst'.",
            "Overeenkomst: de overeenkomst tussen de Klant en Nerd, bestaande uit deze voorwaarden, de Testmachtiging, de Gebruiksregels, de Verwerkersovereenkomst en elke bestelling van een Test.",
            "Schriftelijk: op papier, per e-mail of met een bericht in het Portaal.",
          ],
        },
      ],
    },
    {
      title: "Toepasselijkheid en totstandkoming",
      clauses: [
        "Deze voorwaarden gelden voor elk Account, elke bestelling, elke Test en elke andere rechtsverhouding tussen de Klant en Nerd.",
        "Algemene voorwaarden van de Klant gelden niet. Nerd wijst ze uitdrukkelijk van de hand.",
        "De Overeenkomst komt tot stand wanneer de Klant voor het eerst inlogt in het Portaal. Elke bestelling van een Test valt onder de Overeenkomst. Bij elke bestelling bevestigt de Klant deze voorwaarden, de Testmachtiging, de Gebruiksregels en de Verwerkersovereenkomst opnieuw. Nerd legt die bevestiging vast met het moment, de versie en de gegevens van het verzoek.",
        "Voor een Test geldt de versie van de documenten die de Klant bij de bestelling van die Test heeft bevestigd.",
        "Spreken de documenten elkaar tegen, dan gaat voor een Test eerst de verklaring die de Klant bij de bestelling aanvaardt voor, dan de Testmachtiging, dan deze voorwaarden en dan de Gebruiksregels. Voor persoonsgegevens gaat de Verwerkersovereenkomst voor.",
        "Nerd mag een Account of een bestelling zonder opgaaf van reden weigeren.",
        "Afwijkingen van de Overeenkomst gelden alleen als Nerd ze Schriftelijk heeft bevestigd.",
      ],
    },
    {
      title: "Alleen voor zakelijke klanten",
      clauses: [
        "De Dienst is uitsluitend bestemd voor wie handelt in de uitoefening van een beroep of bedrijf. De Klant verklaart dat hij zo handelt en niet als consument.",
        "Wie de Overeenkomst aangaat voor een organisatie, staat ervoor in dat hij bevoegd is die organisatie te binden.",
        "De artikelen 6:227b lid 1 en 6:227c van het Burgerlijk Wetboek zijn niet van toepassing.",
      ],
    },
    {
      title: "Account en rapportsleutel",
      clauses: [
        "De Klant logt in met een link die Nerd naar zijn e-mailadres stuurt. De Klant zorgt ervoor dat alleen bevoegde personen toegang hebben tot dat e-mailadres en tot het Account.",
        "Alles wat via het Account gebeurt, geldt als handelen van de Klant. De Klant meldt een vermoeden van misbruik van het Account direct aan Nerd.",
        "De Klant geeft juiste en volledige gegevens op en houdt ze actueel.",
        "Een Rapport wordt versleuteld met een rapportsleutel die in de browser van de Klant wordt gemaakt en met een wachtwoordzin van de Klant wordt beveiligd. Nerd kent die wachtwoordzin niet en kan hem niet herstellen. Raakt de Klant de wachtwoordzin kwijt, dan zijn de Rapporten die met die sleutel zijn versleuteld niet meer te lezen. Dat risico draagt de Klant.",
      ],
    },
    {
      title: "De Dienst",
      clauses: [
        "Nerd voert een Test uit met Agents, binnen het Pakket dat de Klant kiest. Wat een Pakket inhoudt, staat op de site op het moment van bestellen.",
        "Nerd voert de Dienst met zorg uit. De Overeenkomst is een inspanningsverbintenis: Nerd garandeert geen resultaat.",
        "Nerd bepaalt hoe een Test wordt uitgevoerd, met welke Agents, AI-modellen en hulpmiddelen, en mag daarbij derden inschakelen.",
        "Een Test komt in een wachtrij en start wanneer hij aan de beurt is. Tijden die Nerd noemt voor de start, de duur of de aflevering zijn schattingen en geen fatale termijnen.",
        "Bij een Pakket waarbij een medewerker de bevindingen beoordeelt voordat het Rapport wordt vrijgegeven, wordt het Rapport pas na die beoordeling afgeleverd.",
        "Nerd mag de Dienst, de Pakketten en het Portaal wijzigen. Een wijziging van een Pakket geldt niet voor een Test die al is besteld.",
        "Nerd streeft naar een Portaal dat beschikbaar is, maar garandeert geen ononderbroken beschikbaarheid. Nerd mag het Portaal tijdelijk buiten gebruik stellen voor onderhoud of beveiliging.",
      ],
    },
    {
      title: "Bevoegdheid en verplichtingen van de Klant",
      clauses: [
        "De Klant bestelt alleen een Test van een Doelwebsite waarvan hij de eigenaar of rechthebbende is, of waarvoor hij aantoonbaar door de eigenaar of rechthebbende is gemachtigd.",
        "De controle van de zeggenschap over een domein in het Portaal is een hulpmiddel voor Nerd. Zij ontslaat de Klant niet van zijn eigen verantwoordelijkheid. De Klant staat ervoor in dat hij bevoegd is de toestemming uit de Testmachtiging te geven, ook als de controle is geslaagd.",
        {
          text: "De Klant zorgt voor eigen rekening en risico voor:",
          items: [
            "de toestemming van derden van wie systemen bij de Doelwebsite betrokken zijn, zoals de hostingprovider, de cloudleverancier, het contentnetwerk en leveranciers van gekoppelde diensten, voor zover hun voorwaarden die toestemming eisen;",
            "het informeren van wie binnen en buiten zijn organisatie van de Test moet weten, zoals zijn beheerders, zijn beveiligingsdienst en zijn hostingprovider;",
            "een recente en geteste back-up van de Doelwebsite en de gegevens daarop, en een manier om de Doelwebsite te herstellen;",
            "het kiezen van een moment waarop een verstoring van de Doelwebsite voor hem aanvaardbaar is;",
            "het in stand houden van het bewijs van zeggenschap tot de Test is afgerond.",
          ],
        },
        "De Klant geeft Nerd alle informatie die voor een veilige uitvoering van de Test van belang is, zoals bijzondere risico's of kwetsbare onderdelen van de Doelwebsite.",
        "De Klant houdt zich aan de Gebruiksregels.",
      ],
    },
    {
      title: "Risico's van een Test",
      clauses: [
        {
          text: "Een Test is een gecontroleerde aanval en is nooit zonder risico, ook niet in een Pakket dat alleen leest. De Klant weet en aanvaardt dat een Test onder meer kan leiden tot:",
          items: [
            "vertraging, foutmeldingen of onbereikbaarheid van de Doelwebsite of van systemen die ermee verbonden zijn;",
            "meldingen en alarmen in beveiligings- en bewakingssystemen en volle logbestanden;",
            "geblokkeerde accounts of adressen, en berichten die de Doelwebsite zelf verstuurt, zoals e-mails of notificaties;",
            "testgegevens die op de Doelwebsite achterblijven, en wijziging of verlies van gegevens;",
            "het zichtbaar worden van vertrouwelijke gegevens, waaronder persoonsgegevens, voor de Agents.",
          ],
        },
        "De Agents zijn autonome systemen op basis van kunstmatige intelligentie. Nerd instrueert en begrenst ze zoals de Testmachtiging beschrijft, maar kan niet garanderen dat een Agent zich in elke situatie aan elke instructie houdt.",
        "De Klant kan een Test in het Portaal stoppen. Nerd stopt de Test dan zo snel als redelijkerwijs mogelijk is. Verzoeken die al onderweg zijn, kunnen nog aankomen.",
        "De risico's van dit artikel komen voor rekening van de Klant, behoudens artikel 16.5. Nerd raadt aan om waar dat kan een testomgeving te laten testen die gelijk is aan de echte website.",
      ],
    },
    {
      title: "Resultaten en het Rapport",
      clauses: [
        "Een Test is een momentopname. Het Rapport beschrijft wat de Agents op het moment van de Test hebben gevonden en geeft een inschatting op basis van het verzamelde bewijs.",
        "Nerd garandeert niet dat een Test alle kwetsbaarheden vindt, dat elke bevinding juist is of dat de ernst van een bevinding juist is ingeschat. Dat een Test niets vindt, betekent niet dat de Doelwebsite veilig is.",
        "Het Rapport is geen certificaat, geen verklaring dat de Doelwebsite aan een wet, norm of eis van een derde voldoet, en geen juridisch advies. Of een Rapport bruikbaar is voor een doel van de Klant, zoals een audit of een verzekering, beoordeelt de Klant zelf.",
        "De Klant beslist zelf wat hij met de bevindingen doet. Het verhelpen van kwetsbaarheden is zijn verantwoordelijkheid. Adviezen in het Rapport zijn algemeen van aard.",
        "Het Rapport is bestemd voor de Klant. De Klant mag het delen met zijn adviseurs, leveranciers, verzekeraars en toezichthouders. De Klant presenteert het Rapport niet als een garantie van Nerd. Derden kunnen aan het Rapport geen rechten ontlenen.",
        "Nerd stuurt een code waarmee de Klant het Rapport opent. De code is beperkt geldig. Zolang het Account bestaat, kan de Klant een nieuwe code aanvragen.",
        "Blijkt na aflevering dat een Test zonder geldige machtiging is uitgevoerd, dan mag Nerd het Rapport intrekken en ontoegankelijk maken.",
      ],
    },
    {
      title: "Prijzen en betaling",
      clauses: [
        "De prijs van een Test is de prijs die bij de bestelling wordt getoond. Prijzen zijn in euro en exclusief btw en andere heffingen.",
        "De Klant betaalt vooraf, uit zijn Tegoed of door de Test bij de bestelling af te rekenen. Betalingen lopen via de betaaldienstverlener die Nerd aanwijst. Nerd stuurt facturen elektronisch.",
        "Bij de bestelling wordt de prijs van het Pakket gereserveerd. Een voltooide Test kost die prijs. Een Test die eerder eindigt met een gedeeltelijk resultaat, of die de Klant stopt terwijl hij loopt, kost het gedane werk, tot ten hoogste die prijs.",
        "Een Test die aan de kant van Nerd mislukt of zonder bruikbaar resultaat eindigt, of die wordt geannuleerd voordat hij is gestart, kost niets. Het gereserveerde bedrag komt dan vrij.",
        "Eindigt een voltooide Test met een schoon resultaat volgens de regel die het Portaal daarvoor geeft, dan houdt Nerd alleen het bedrag dat bij de bestelling voor een schoon resultaat is genoemd. De rest komt terug op het Tegoed. Nerd mag een hoge teruggave eerst controleren.",
        "Nerd stelt vast wat een Test heeft gekost en of een resultaat schoon is. De administratie van Nerd is daarbij beslissend, tenzij de Klant het tegendeel bewijst.",
        "Nerd mag prijzen wijzigen. Een wijziging geldt niet voor een Test die al is besteld.",
        "De Klant mag een betaling niet opschorten en een vordering niet verrekenen. Draait de Klant een betaling terug of betwist hij die bij zijn bank of kaartuitgever, dan mag Nerd het Account opschorten tot de zaak is opgelost.",
      ],
    },
    {
      title: "Tegoed",
      clauses: [
        "Tegoed is een vooruitbetaling voor Tests. Het is alleen te gebruiken voor de Dienst, niet overdraagbaar, en levert geen rente op.",
        "Tegoed is geldig gedurende de termijn die bij het opwaarderen en op de saldopagina in het Portaal wordt getoond. Tegoed dat is gereserveerd voor een Test die wacht of loopt, vervalt niet voordat die Test is afgerekend. Nerd herinnert de Klant vooraf aan het vervallen.",
        "Tegoed dat na de geldigheidstermijn niet is gebruikt, vervalt zonder recht op terugbetaling.",
        "Zolang gekocht Tegoed niet is gebruikt en niet is vervallen, betaalt Nerd het op verzoek van de Klant terug op het betaalmiddel waarmee het is gekocht. Tegoed dat Nerd zonder betaling heeft toegekend, wordt niet terugbetaald.",
        "Bij verwijdering van het Account betaalt Nerd gekocht en niet gebruikt Tegoed terug vanaf het minimumbedrag dat het Portaal daarbij noemt, tenzij er een onderzoek naar misbruik loopt. Een lager bedrag vervalt.",
      ],
    },
    {
      title: "Annuleren, stoppen en opschorten",
      clauses: [
        "De Klant kan een Test die nog niet is gestart kosteloos annuleren. Een lopende Test kan de Klant stoppen. Hij betaalt dan het gedane werk volgens artikel 9.3.",
        {
          text: "Nerd mag een Test weigeren, uitstellen, onderbreken of stoppen, en een Account of een domein blokkeren, als:",
          items: [
            "er twijfel is of de Klant bevoegd is de Test te laten uitvoeren, of het bewijs van zeggenschap is vervallen of ingetrokken;",
            "Nerd een melding van een derde over de Test ontvangt, of een verzoek of aanwijzing van een hostingprovider, een netwerkbeheerder of een bevoegde instantie;",
            "de Test naar het oordeel van Nerd schade kan toebrengen aan de Doelwebsite, aan derden of aan Nerd;",
            "de Klant de Overeenkomst niet nakomt of Nerd dat op goede gronden vermoedt;",
            "de wet of een rechterlijk bevel dat vereist.",
          ],
        },
        "Nerd is door een maatregel uit het vorige lid geen vergoeding verschuldigd. Stopt Nerd een Test om een reden die voor rekening van de Klant komt, dan betaalt de Klant het gedane werk. In andere gevallen kost de gestopte Test niets.",
        "Is het bewijs van zeggenschap bij de start van een Test niet meer aanwezig, dan wacht de Test. Wordt het bewijs niet binnen de termijn hersteld die het Portaal noemt, dan vervalt de Test kosteloos.",
      ],
    },
    {
      title: "Meldingen van derden",
      clauses: [
        "Nerd heeft een meldpunt voor derden die verkeer van de scanner van Nerd opmerken. Nerd behandelt meldingen volgens de werkwijze op de pagina voor het melden van misbruik.",
        "Nerd mag aan de melder, aan de hostingprovider van Nerd of van de Doelwebsite en aan bevoegde instanties laten zien dat een Test was toegestaan. Nerd mag daarvoor de domeinnaam, het moment van de Test, de machtiging en het bewijs van zeggenschap delen, met de gegevens van het Account voor zover dat nodig is.",
        "De Klant werkt mee aan de behandeling van een melding en beantwoordt vragen van Nerd daarover binnen de termijn die Nerd noemt.",
        "Blijkt een Test zonder geldige machtiging te zijn besteld, dan mag Nerd de Overeenkomst direct beëindigen, het Rapport intrekken, de zaak melden bij de rechthebbende en bij bevoegde instanties, en de gegevens bewaren die daarvoor nodig zijn. Artikel 17 is dan van toepassing.",
      ],
    },
    {
      title: "Vertrouwelijkheid",
      clauses: [
        "Elke partij houdt geheim wat zij van de andere partij ontvangt en waarvan zij weet of moet begrijpen dat het vertrouwelijk is. De bevindingen van een Test en het Rapport zijn vertrouwelijke informatie van de Klant.",
        "Het Rapport is versleuteld met de sleutel van de Klant. Nerd kan het niet lezen. De korte lijst van bevindingen in het Portaal en de voortgangsberichten zijn niet op die manier verzegeld. Medewerkers van Nerd raadplegen die alleen als dat nodig is voor de beoordeling van een Test, voor ondersteuning waar de Klant om vraagt of voor een onderzoek naar misbruik.",
        "De geheimhouding geldt niet voor informatie die al openbaar was, die een partij rechtmatig van een derde heeft gekregen, of die een partij op grond van de wet of een rechterlijk bevel moet verstrekken. Artikel 12 blijft van toepassing.",
        "Nerd mag gegevens over Tests gebruiken om de Dienst te verbeteren en voor statistiek, voor zover die gegevens niet tot de Klant of de Doelwebsite te herleiden zijn.",
        "Nerd noemt de Klant niet als referentie zonder zijn toestemming.",
      ],
    },
    {
      title: "Intellectuele eigendom",
      clauses: [
        "Alle rechten op de Dienst, het Portaal, de Agents, de werkwijze en de vorm van het Rapport berusten bij Nerd of zijn licentiegevers. De Overeenkomst draagt geen rechten over.",
        "De Klant mag het Rapport en de bevindingen vrij gebruiken voor zijn eigen organisatie en voor het verbeteren van de Doelwebsite.",
        "De Klant maakt de Dienst niet na, onderzoekt de werking van de Agents niet door ze te ontleden en biedt de Dienst niet onder eigen naam aan derden aan zonder Schriftelijke toestemming van Nerd.",
      ],
    },
    {
      title: "Persoonsgegevens",
      clauses: [
        "Hoe Nerd omgaat met de persoonsgegevens van de Klant staat in de Privacyverklaring.",
        "Voor persoonsgegevens op de Doelwebsite is de Klant verwerkingsverantwoordelijke en Nerd verwerker. Daarvoor geldt de Verwerkersovereenkomst.",
        "De Klant staat ervoor in dat hij persoonsgegevens op de Doelwebsite door Nerd mag laten verwerken voor de Test.",
      ],
    },
    {
      title: "Aansprakelijkheid van Nerd",
      clauses: [
        "De aansprakelijkheid van Nerd, op welke grond ook, is beperkt tot vergoeding van directe schade en tot ten hoogste het bedrag, exclusief btw, dat de Klant heeft betaald voor de Test waaruit de schade is voortgekomen. Hangt de schade niet met een bepaalde Test samen, dan is het maximum het bedrag dat de Klant in de drie maanden voor het ontstaan van de schade aan Nerd heeft betaald. Keert een aansprakelijkheidsverzekering van Nerd in het betreffende geval een hoger bedrag uit, dan geldt dat hogere bedrag als maximum.",
        {
          text: "Directe schade is uitsluitend:",
          items: [
            "de redelijke kosten om de oorzaak en de omvang van de schade vast te stellen;",
            "de redelijke kosten om een gebrekkige prestatie van Nerd alsnog aan de Overeenkomst te laten beantwoorden;",
            "de redelijke kosten om schade te voorkomen of te beperken, voor zover die kosten tot beperking van directe schade hebben geleid.",
          ],
        },
        "Nerd is niet aansprakelijk voor andere schade, zoals gevolgschade, gederfde omzet of winst, gemiste besparingen, schade door bedrijfsstilstand, reputatieschade, verlies, wijziging of beschadiging van gegevens, kosten van herstel van de Doelwebsite, boetes en aanspraken van derden.",
        {
          text: "Nerd is in het bijzonder niet aansprakelijk voor schade:",
          items: [
            "die het gevolg is van een Test die binnen de Testmachtiging is uitgevoerd, waaronder de risico's van artikel 7;",
            "doordat een kwetsbaarheid niet is gevonden, een bevinding onjuist is of de ernst anders is dan ingeschat;",
            "door beslissingen die de Klant op basis van het Rapport neemt of nalaat;",
            "door misbruik van een kwetsbaarheid door derden, voor, tijdens of na een Test;",
            "doordat de Klant onjuiste of onvolledige gegevens heeft gegeven of niet bevoegd was;",
            "door het kwijtraken van de wachtwoordzin van de rapportsleutel;",
            "door het niet of niet goed werken van diensten van derden, zoals hosting, betaaldiensten, e-mail en AI-modellen.",
          ],
        },
        "De beperkingen en uitsluitingen van dit artikel gelden niet voor schade die het gevolg is van opzet of bewuste roekeloosheid van Nerd of van zijn leidinggevenden.",
        "Nerd is pas aansprakelijk wegens een tekortkoming nadat de Klant Nerd Schriftelijk in gebreke heeft gesteld met een redelijke termijn om de tekortkoming te herstellen, en Nerd ook daarna tekortschiet.",
        "De Klant meldt schade Schriftelijk aan Nerd binnen 30 dagen nadat hij de schade heeft ontdekt of had kunnen ontdekken. Elke vordering tot schadevergoeding vervalt 12 maanden na het ontstaan van de schade.",
        "Bestuurders, medewerkers en hulppersonen van Nerd kunnen zich tegenover de Klant op dit artikel en op artikel 17 beroepen.",
      ],
    },
    {
      title: "Vrijwaring door de Klant",
      clauses: [
        {
          text: "De Klant vrijwaart Nerd en zijn bestuurders, medewerkers en hulppersonen tegen alle aanspraken van derden, en vergoedt alle schade, boetes en kosten, waaronder de redelijke kosten van juridische bijstand, die verband houden met:",
          items: [
            "een Test van een website of systeem waarvoor de Klant niet of niet volledig bevoegd was toestemming te geven, of waarvoor een vereiste toestemming van een derde ontbrak;",
            "onjuiste of onvolledige gegevens van de Klant, waaronder het bewijs van zeggenschap en een machtiging;",
            "de uitvoering van een Test binnen de Testmachtiging, waaronder de gevolgen voor de Doelwebsite, voor systemen van derden die ermee verbonden zijn en voor de gebruikers daarvan;",
            "persoonsgegevens op de Doelwebsite die de Klant niet door Nerd had mogen laten verwerken;",
            "een schending van de Overeenkomst of de Gebruiksregels door de Klant;",
            "het gebruik dat de Klant of een derde van het Rapport of de bevindingen maakt.",
          ],
        },
        "Derden zijn onder meer de eigenaar en de gebruikers van de Doelwebsite, hostingproviders en andere leveranciers, betrokkenen in de zin van de privacywetgeving, toezichthouders en opsporingsinstanties.",
        "De vrijwaring geldt niet voor zover de aanspraak het gevolg is van opzet of bewuste roekeloosheid van Nerd of van zijn leidinggevenden.",
        "Nerd meldt een aanspraak zo snel mogelijk aan de Klant. Nerd mag zijn eigen verweer voeren. De Klant geeft Nerd alle medewerking en informatie die daarvoor nodig is.",
        "Wordt Nerd in verband met een Test betrokken in een onderzoek van een toezichthouder of een opsporingsinstantie, of ontvangt Nerd een klacht van een hostingprovider, dan bevestigt de Klant op eerste verzoek Schriftelijk dat hij de Test heeft besteld en daartoe bevoegd was, en geeft hij Nerd de stukken waaruit dat blijkt.",
      ],
    },
    {
      title: "Overmacht",
      clauses: [
        "Nerd is niet gehouden een verplichting na te komen als Nerd daarin wordt gehinderd door een omstandigheid die niet aan Nerd is toe te rekenen.",
        "Daaronder vallen in elk geval: storingen van internet, stroom, hosting, betaaldiensten, e-mail en AI-modellen, het tekortschieten van leveranciers, het blokkeren van adressen van de scanner door derden, aanvallen op de systemen van Nerd, maatregelen van een overheid of een hostingprovider, en ziekte van personen die niet eenvoudig te vervangen zijn.",
        "Duurt de overmacht langer dan 30 dagen, dan mag elke partij de betrokken Test annuleren. Het gereserveerde bedrag komt dan vrij. Nerd is geen schadevergoeding verschuldigd.",
      ],
    },
    {
      title: "Duur en einde",
      clauses: [
        "De Overeenkomst geldt voor onbepaalde tijd.",
        "De Klant kan de Overeenkomst op elk moment beëindigen door zijn Account in het Portaal te verwijderen. De verwijdering gaat in na de bedenktijd die het Portaal noemt. Daarna zijn de Tests en de Rapporten gewist.",
        "Nerd kan de Overeenkomst opzeggen met een termijn van 30 dagen. Nerd betaalt dan het gekochte en niet gebruikte Tegoed terug.",
        "Nerd mag de Overeenkomst zonder termijn en zonder ingebrekestelling opschorten of beëindigen als de Klant de Overeenkomst of de Gebruiksregels schendt, als een Test zonder geldige machtiging is besteld, als de Klant failliet gaat of surseance van betaling aanvraagt, of als voortzetting van Nerd redelijkerwijs niet kan worden gevraagd. Nerd mag zijn schade en kosten dan verrekenen met het Tegoed.",
        "Bepalingen die naar hun aard bedoeld zijn om na het einde te blijven gelden, blijven gelden. Dat zijn in elk geval de artikelen 8, 12, 13, 14, 16, 17 en 21.",
      ],
    },
    {
      title: "Wijziging van deze voorwaarden",
      clauses: [
        "Nerd mag deze voorwaarden en de documenten die erbij horen wijzigen. Nerd maakt een wijziging ten minste 30 dagen vooraf bekend per e-mail of in het Portaal. Een wijziging die de wet vereist of die alleen in het voordeel van de Klant is, mag direct ingaan.",
        "Is de Klant het niet eens met een wijziging, dan kan hij de Overeenkomst beëindigen tot de dag waarop de wijziging ingaat. Nerd betaalt dan het gekochte en niet gebruikte Tegoed terug.",
        "Voor een Test die al is besteld, blijft de versie gelden die de Klant bij die bestelling heeft bevestigd.",
      ],
    },
    {
      title: "Slotbepalingen",
      clauses: [
        "Op de Overeenkomst en op alles wat ermee samenhangt is Nederlands recht van toepassing. Het Weens Koopverdrag is niet van toepassing.",
        "Partijen proberen een geschil eerst in overleg op te lossen. Lukt dat niet, dan is uitsluitend de rechtbank Midden-Nederland bevoegd, tenzij de wet dwingend een andere rechter aanwijst.",
        "De Klant mag rechten en plichten uit de Overeenkomst niet overdragen zonder Schriftelijke toestemming van Nerd. Nerd mag de Overeenkomst overdragen aan een rechtsopvolger of aan een onderneming die de Dienst voortzet.",
        "Is een bepaling nietig of wordt zij vernietigd, dan blijven de andere bepalingen gelden. Voor de nietige of vernietigde bepaling geldt dan een bepaling die het doel ervan zo dicht mogelijk benadert.",
        "Communicatie tussen partijen mag elektronisch. De administratie en de logbestanden van Nerd leveren volledig bewijs op, tenzij de Klant het tegendeel bewijst.",
        "Deze voorwaarden zijn opgesteld in het Nederlands en in het Engels. Bij een verschil beslist de Nederlandse tekst.",
        "Klachten en vragen stuurt de Klant naar info@hackmywebsite.ai. Nerd reageert binnen een redelijke termijn.",
      ],
    },
  ],
};
