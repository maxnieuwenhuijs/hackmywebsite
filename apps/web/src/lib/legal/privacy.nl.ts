import type { LegalText } from "./types";

// What this statement says must be true of the code: the data per purpose follows prisma/schema.prisma, the
// retention periods follow src/lib/account-deletion-core.ts (7 years tax, 2 years security), src/lib/request-log.ts
// (90 days), src/lib/email-sender.ts (180 days) and src/lib/report-bundle.ts, and the recipients are the services
// the code calls (Stripe, Resend, OrcaRouter, DeepSeek) and the host of the server. What the chat sends to
// DeepSeek follows src/lib/chat-core.ts. Change one of those and
// change this text and privacy.en.ts with it.
export const privacyNl: LegalText = {
  title: "Privacyverklaring",
  summary:
    "Welke persoonsgegevens wij verwerken als je hackmywebsite.ai bezoekt of gebruikt, waarom, hoe lang, met wie wij ze delen en welke rechten je hebt.",
  articles: [
    {
      title: "Wie verantwoordelijk is",
      clauses: [
        "hackmywebsite.ai is een dienst van Nerd B.V., gevestigd in Almere en ingeschreven bij de Kamer van Koophandel onder nummer 97323284. Nerd B.V. is de verwerkingsverantwoordelijke voor de verwerkingen die in deze verklaring staan. 'Wij' en 'ons' zijn Nerd B.V.",
        "Voor vragen over privacy of om een recht uit te oefenen mail je naar info@hackmywebsite.ai of bel je (+31) 6 10 71 26 55. Wij hebben geen functionaris voor gegevensbescherming aangesteld, omdat wij daartoe niet verplicht zijn.",
      ],
    },
    {
      title: "Twee rollen",
      clauses: [
        "Voor de gegevens van onze klanten, van bezoekers van de site en van mensen die een melding bij ons doen, zijn wij verwerkingsverantwoordelijke. Daarover gaat deze verklaring.",
        "Tijdens een test kunnen onze agents persoonsgegevens tegenkomen die op de geteste website staan, bijvoorbeeld van de klanten van onze klant. Voor die gegevens is onze klant verantwoordelijk en zijn wij verwerker. De afspraken daarover staan in de verwerkersovereenkomst, die deel is van de overeenkomst met de klant. Ben je een betrokkene van een geteste website, dan kun je met je vragen terecht bij de eigenaar van die website.",
      ],
    },
    {
      title: "Welke gegevens wij verwerken en waarom",
      clauses: [
        {
          text: "Wij verwerken alleen wat nodig is voor het doel waarvoor wij het hebben gekregen. Per doel staat hieronder welke gegevens het zijn, op welke grondslag uit de AVG wij ze verwerken en hoe lang wij ze bewaren.",
          table: {
            head: ["Doel", "Gegevens", "Grondslag", "Bewaartermijn"],
            rows: [
              [
                "Account en inloggen",
                "E-mailadres, de naam die wij uit je e-mailadres afleiden, je taal, de momenten waarop je inlogt, het moment waarop je het portaal voor het laatst gebruikte, je IP-adres en het type browser. Wij gebruiken geen wachtwoorden: je logt in met een link of een code in een e-mail.",
                "Uitvoering van de overeenkomst",
                "Zolang je account bestaat. Na verwijdering van het account worden naam en e-mailadres gewist.",
              ],
              [
                "Aantonen dat een test is toegestaan",
                "De domeinnaam, het bewijs dat je er zeggenschap over hebt, een machtiging die je uploadt, de verklaring die je bij elke test aanvaardt, en daarbij het moment, je IP-adres en het type browser.",
                "Gerechtvaardigd belang: kunnen aantonen, ook achteraf en tegenover derden, dat een test met toestemming is uitgevoerd",
                "Tot twee jaar na verwijdering van het account",
              ],
              [
                "Betalingen en facturen",
                "Naam of bedrijfsnaam, factuuradres en land, btw-nummer, bedragen, betalingen, terugbetalingen en facturen. Kaartgegevens zien en bewaren wij niet: die verwerkt Stripe.",
                "Uitvoering van de overeenkomst en de wettelijke fiscale bewaarplicht",
                "Zeven jaar",
              ],
              [
                "Tests uitvoeren en de voortgang tonen",
                "Het adres van de geteste website, de bevindingen (titel, ernst, status en plaats), de voortgangsberichten van de agents en een logboek van de verzoeken die onze scanner heeft gedaan (tijdstip, methode, host, pad zonder parameters, statuscode). Dat logboek bevat nooit de inhoud van een verzoek, een cookie of een autorisatieheader.",
                "Uitvoering van de overeenkomst",
                "Bevindingen en voortgang: tot 90 dagen na het einde van de test. Het volledige verzoeklogboek: 90 dagen. De samenvatting daarvan: twee jaar.",
              ],
              [
                "Het rapport afleveren",
                "Het versleutelde rapport, je publieke rapportsleutel en je versleutelde privesleutel, en de momenten waarop een rapport is geopend, met IP-adres en type browser. Het rapport is versleuteld met jouw sleutel: wij kunnen het niet lezen.",
                "Uitvoering van de overeenkomst",
                "Het rapport: tot 90 dagen na het einde van de test; daarna wordt het automatisch gewist. Je kunt het eerder laten wissen. Verlopen aflevercodes: 90 dagen.",
              ],
              [
                "E-mail en meldingen",
                "Je e-mailadres, het onderwerp en de afleverstatus van berichten die wij je sturen. De inhoud van een bericht wissen wij zodra het is verzonden.",
                "Uitvoering van de overeenkomst",
                "180 dagen",
              ],
              [
                "Beveiliging en het voorkomen van misbruik",
                "Een logboek van handelingen in je account en van handelingen van onze medewerkers, met moment, IP-adres en type browser, en tellers die te veel verzoeken in korte tijd tegenhouden.",
                "Gerechtvaardigd belang: de dienst en onze klanten beveiligen en misbruik kunnen onderzoeken",
                "Twee jaar",
              ],
              [
                "Meldingen van derden over ons scanverkeer",
                "Van de melder: naam en e-mailadres, het IP-adres en het doel waarover de melding gaat, de melding zelf en wat wij ermee hebben gedaan.",
                "Gerechtvaardigd belang en de verplichtingen tegenover onze hostingprovider om meldingen vast te leggen",
                "Twee jaar",
              ],
              [
                "Contact",
                "Wat je ons mailt of aan de telefoon vertelt, en je contactgegevens.",
                "Gerechtvaardigd belang: je vraag kunnen beantwoorden",
                "Tot een jaar na het laatste contact, tenzij het bericht bij een van de doelen hierboven hoort",
              ],
              [
                "Vragen in de chat",
                "De vragen die je stelt en de antwoorden die je krijgt. Ben je ingelogd, dan ook het pakket, de status, de website en de datum van je laatste tests. Een AI-model schrijft de antwoorden. Voordat een vraag daarheen gaat, maskeren wij e-mailadressen, sleutels en tokens die erin staan.",
                "Gerechtvaardigd belang: je vraag meteen kunnen beantwoorden",
                "Wij slaan het gesprek niet op. Het staat in je browser totdat je de pagina sluit of opnieuw laadt.",
              ],
              [
                "Zien waar bezoekers vandaan komen",
                "Tellingen per dag van hoeveel bezoeken van welke site, zoekmachine of advertentie kwamen, en op welke openbare pagina ze begonnen. Een telling bevat geen IP-adres, geen browser en geen bezoeker. Van een nieuw account bewaren wij via welke advertentie of site de aanmelding kwam. Ben je akkoord gegaan met de statistiekcookies, dan ontvangt Google Analytics ook welke openbare pagina's je bekijkt; de cookieverklaring zegt hoe.",
                "De tellingen en de herkomst van een account: gerechtvaardigd belang, weten welke advertenties en sites klanten opleveren. Google Analytics: je toestemming, die je altijd kunt intrekken",
                "De tellingen bevatten geen persoonsgegevens en blijven bewaard. De herkomst van een account: zolang het account bestaat. Google Analytics: maximaal 14 maanden.",
              ],
              [
                "Het verwijzingsprogramma",
                "Van een verwijzer: naam en e-mailadres, de verwijzingslinks, de kliks daarop (moment en soort browser, en een gehashte sleutel van het IP-adres), de toegerekende accounts en tests, de verschuldigde vergoeding en de uitbetalingsgegevens (bedrag, datum, methode en referentie). Van een klant die via een verwijzingslink kwam: de verwijzer via wie het account kwam, en de momenten van de eerste betaalde test.",
                "Uitvoering van de overeenkomst met de verwijzer; voor het toerekenen van een nieuw account het gerechtvaardigd belang om de verwijzer te belonen die de klant bracht",
                "Zolang het verwijzingsprogramma loopt en zo lang als nodig is voor de uitbetalings- en boekhoudgegevens.",
              ],
            ],
          },
        },
        "Wij gebruiken je gegevens niet om je advertenties te tonen, wij verkopen ze niet en wij maken geen profielen van je.",
        "De gegevens voor je account, voor betalingen en voor het bewijs dat een test is toegestaan hebben wij nodig om de dienst te kunnen leveren. Geef je ze niet, dan kunnen wij geen test voor je uitvoeren.",
      ],
    },
    {
      title: "Met wie wij gegevens delen",
      clauses: [
        {
          text: "Wij schakelen de volgende partijen in. Zij krijgen alleen wat zij voor hun taak nodig hebben.",
          table: {
            head: ["Partij", "Waarvoor", "Wat zij ontvangen", "Vestigingsland"],
            rows: [
              ["LeaseWeb Netherlands B.V.", "De server waarop het portaal, de database en de rapporten staan", "Alle gegevens die wij opslaan, op een server in Amsterdam", "Nederland"],
              ["Stripe Payments Europe, Ltd.", "Betalingen, facturen en de btw-berekening", "E-mailadres, naam, factuuradres, btw-nummer, bedragen, en bij een losse test de naam van het pakket en de geteste domeinnaam", "Ierland"],
              ["Resend, Inc.", "Het verzenden van e-mail, zoals inloglinks, rapportcodes en meldingen", "Je e-mailadres en de inhoud van het bericht", "Verenigde Staten"],
              ["Continuum AI Pte. Ltd. (OrcaRouter)", "De AI-modellen waarop de testagents werken", "Het adres van de geteste website en de antwoorden die die website tijdens de test geeft. Geen accountgegevens.", "Singapore"],
              ["Hangzhou DeepSeek Artificial Intelligence Co., Ltd. (DeepSeek)", "De AI-modellen die de tekst van het rapport schrijven en vragen in de chat beantwoorden", "Voor het rapport: het adres van de geteste website en de bevindingen, nadat e-mailadressen, sleutels en tokens daarin zijn gemaskeerd. Geen accountgegevens. Voor de chat: je vragen en de antwoorden daarop, op dezelfde manier gemaskeerd, en als je bent ingelogd het pakket, de status, de website en de datum van je laatste tests. Je naam, e-mailadres en IP-adres sturen wij niet mee.", "China"],
              ["Google Ireland Limited (Google Analytics)", "Statistieken van bezoeken aan de openbare pagina's, alleen na je toestemming", "Welke openbare pagina's je browser bekijkt, met de campagne van een advertentie als het adres die bevat, een kenmerk van je browser uit een cookie, en het soort apparaat en browser. Google Analytics slaat je IP-adres niet op. Geen accountgegevens, en geen pagina van het portaal of adres van een rapport.", "Ierland"],
            ],
          },
        },
        "Krijgen wij een melding over ons scanverkeer, of vraagt onze hostingprovider daarom, dan kunnen wij aan de melder of de hostingprovider laten zien dat de test was toegestaan. Daarvoor delen wij de domeinnaam, het moment van de test en het bewijs van de machtiging, en niet meer dan nodig is.",
        "Wij geven gegevens aan politie, justitie of een toezichthouder als de wet ons daartoe verplicht.",
        "Bij een fusie of overname van (een deel van) ons bedrijf kunnen gegevens overgaan op de opvolger, die aan deze verklaring gebonden blijft.",
      ],
    },
    {
      title: "Gegevens buiten de Europese Economische Ruimte",
      clauses: [
        "Onze eigen server staat in Nederland. Resend, OrcaRouter en DeepSeek zijn gevestigd buiten de Europese Economische Ruimte, en Stripe en Google kunnen gegevens doorgeven aan hun Amerikaanse moederbedrijven.",
        "Doorgifte naar een land zonder adequaatheidsbesluit van de Europese Commissie vindt alleen plaats op basis van een doorgiftemechanisme uit hoofdstuk V van de AVG, in de regel de standaardcontractbepalingen van de Europese Commissie. Je kunt bij ons opvragen welke waarborg voor welke partij geldt.",
      ],
    },
    {
      title: "Hoe wij gegevens beveiligen",
      clauses: [
        {
          text: "Wij nemen passende technische en organisatorische maatregelen. De belangrijkste:",
          items: [
            "Verbindingen met de site en het portaal zijn versleuteld.",
            "Een rapport wordt versleuteld met een sleutel die in jouw browser is gemaakt. Wij bewaren alleen de versleutelde versie en kunnen het rapport niet lezen. De korte lijst van bevindingen in het portaal (titel, ernst, status en plaats) en de voortgangsberichten zijn niet op die manier verzegeld.",
            "Inloglinks, inlogcodes, rapportcodes en toegangstokens bewaren wij alleen als hash, niet in leesbare vorm.",
            "Medewerkers hebben toegang op basis van hun rol, loggen in met een tweede factor, en hun handelingen worden vastgelegd.",
            "De systemen die de tests uitvoeren hebben geen toegang tot de klantendatabase en weten niet van welke klant een test is.",
            "Het rapport maskeert wachtwoorden, tokens, sleutels en e-mailadressen die tijdens een test zijn gezien.",
          ],
        },
        "Geen beveiliging is volmaakt. Ontdekken wij een inbreuk die risico voor je oplevert, dan melden wij dat aan jou en aan de Autoriteit Persoonsgegevens zoals de AVG voorschrijft.",
      ],
    },
    {
      title: "Je rechten",
      clauses: [
        {
          text: "Je hebt het recht om:",
          items: [
            "in te zien welke gegevens wij van je verwerken;",
            "onjuiste gegevens te laten verbeteren;",
            "je gegevens te laten wissen;",
            "de verwerking te laten beperken;",
            "bezwaar te maken tegen een verwerking die op ons gerechtvaardigd belang berust;",
            "je gegevens in een gangbaar formaat te ontvangen of te laten overdragen.",
          ],
        },
        "Je account verwijder je zelf in het portaal, op de pagina Account. De verwijdering gaat zeven dagen na je verzoek in, en in die tijd kun je haar nog intrekken. Wat wij na verwijdering nog bewaren, en hoe lang, staat in artikel 3.",
        "Een ander verzoek mail je naar info@hackmywebsite.ai. Wij reageren binnen een maand. Wij kunnen je vragen te bevestigen dat het verzoek van jou komt, bijvoorbeeld door in te loggen.",
        "Gegevens die wij op grond van de wet moeten bewaren, zoals facturen, of die wij nodig hebben om te kunnen aantonen dat een test was toegestaan, kunnen wij niet eerder wissen dan de termijnen in artikel 3.",
        "Ben je het niet eens met hoe wij met je gegevens omgaan, dan horen wij dat graag eerst zelf. Je kunt ook een klacht indienen bij de Autoriteit Persoonsgegevens (autoriteitpersoonsgegevens.nl).",
      ],
    },
    {
      title: "Geautomatiseerde besluiten",
      clauses: [
        "Onze tests worden uitgevoerd door AI-agents. Die nemen geen besluiten over personen. Wij nemen geen besluiten met rechtsgevolgen voor jou die alleen op geautomatiseerde verwerking berusten: een account of een domein blokkeren doet altijd een medewerker.",
      ],
    },
    {
      title: "Voor wie de dienst is",
      clauses: ["hackmywebsite.ai is bedoeld voor bedrijven en professionals. De dienst is niet gericht op personen jonger dan 18 jaar en wij verwerken niet bewust hun gegevens."],
    },
    {
      title: "Wijzigingen",
      clauses: [
        "Wij passen deze verklaring aan als onze dienst of de wet verandert. Bovenaan staat welke versie je leest en sinds wanneer die geldt. Bij een ingrijpende wijziging laten wij het klanten per e-mail of in het portaal weten.",
      ],
    },
  ],
};
