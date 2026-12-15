# hackmywebsite.ai-rapporten maken

Deze gids zorgt dat elk scanrapport dezelfde vorm krijgt: rustig, kort en in gewone taal, met de details ingeklapt. Dat geldt of je het rapport zelf schrijft, door een AI laat schrijven of later door `report_html.mjs` laat bouwen.

## Wat er in de kit zit

| Bestand | Waarvoor |
|---|---|
| `hackmywebsite-report.css` | Alle opmaak: kleuren (altijd licht), onderdelen, animaties, telefoon, print |
| `hackmywebsite-report.js` | Risicokaart, filters, inklappen, tooltips, kopieerknoppen. Leest alles uit de HTML |
| `voorbeeld.html` | Compleet werkend rapport met verzonnen gegevens. **Dit is het sjabloon** |
| `story.mjs` | De intro waarmee elk rapport opent: leest de feiten uit het rapport en kiest de scènes |
| `bundle.mjs` | Voegt CSS, JS en het lettertype samen tot één deelbaar HTML-bestand en zet de intro ervoor |
| `pdf.mjs` en `pdf/` | De zetter: maakt van het rapport een opgemaakt PDF-document op A4 en zet dat in het rapportbestand |
| `fonts/` | Het lettertype van de titels (Fraunces, dat van de site), met zijn licentie. Gaat mee in elk rapport |
| `fonts/pdf/` | De lettertypen van het PDF-document (Inter, Fraunces en Geist Mono), met hun licenties |
| `GIDS.md` | Dit bestand: werkwijze, schrijfregels en de prompt |

## Werkwijze in vier stappen

1. **Scan draaien.** Daarna staan `findings.json` en `scan.json` in `scans/<scan-id>/`.
2. **Bron schrijven.** Kopieer `voorbeeld.html` naar `scans/<scan-id>/rapport.src.html` en zet de twee paden naar de kit op `../../report-kit/`. Vul de inhoud met de prompt hieronder, of schrijf hem zelf met de regels uit deze gids.
3. **Bundelen.**
   ```bash
   node report-kit/bundle.mjs scans/<scan-id>/rapport.src.html scans/<scan-id>/rapport.html
   node report-kit/pdf.mjs --embed scans/<scan-id>/rapport.html
   ```
   De bundel maakt ook de intro, uit het rapport zoals het er dan staat. De tweede regel zet het PDF-document in het rapport, zie "Het PDF-document".
4. **Controleren** met de lijst onderaan. Pas daarna delen.

## De opbouw (vast, in deze volgorde)

0. **Intro:** een korte samenvatting in beeld die meebeweegt met het scrollen. Wordt automatisch gemaakt, zie hieronder.
1. **Bovenbalk:** merk, navigatie en bewaren als PDF.
2. **Kop:** het eindoordeel in maximaal acht woorden, drie korte zinnen uitleg en twee knoppen.
3. **Overzicht:** één rode melding (alleen bij kritiek of hoog), drie cijfers en een ernstbalk.
4. **Risicokaart:** wordt automatisch gebouwd uit de bevindingen.
5. **Stappenplan:** de bevindingen samengevoegd tot klussen, in drie kolommen: Vandaag, Deze week, Deze maand.
6. **Bevindingen:** één ingeklapte regel per punt. Open je een punt, dan zie je drie vragen. Het technische bewijs zit daaronder, nog een keer ingeklapt.
7. **Achtergrond:** Wat goed gaat, Grenzen, Woordenlijst en Over dit rapport. Alles ingeklapt.
8. **Volgende stap:** een donker blok met de eerste klus.

**Minder is meer.** Voeg geen extra secties, kaarten of grafieken toe. Twijfel je of iets erin moet, zet het dan in een inklapblok of laat het weg.

## De intro: samenvatting in beeld

Elk rapport opent met een paar schermen die meebewegen met het scrollen: welke site, hoeveel punten, het oordeel, de belangrijkste punten, wat goed ging en waar je begint. Daarna schuift het rapport zelf erover. Rechtsboven staat altijd "Sla over".

- **De intro zegt niets nieuws.** Elk getal, elke titel en elk label komt uit het rapport eronder, in de taal van dat rapport. Klopt het rapport niet met zichzelf (het cijfer zegt 12, de lijst heeft er 11), dan komt er geen intro.
- **Schrijf hem niet zelf.** Het blok tussen `<!-- story:start -->` en `<!-- story:end -->` wordt gemaakt door `story.mjs`. `report_kit_build.mjs` en `bundle.mjs` doen dat vanzelf. Met de hand kan ook: `node report-kit/story.mjs rapport.src.html`.
- **De stijl van de homepage.** Wit met een lichte blauwe tint, titels in de schreefletter van de site, dunne lijnen en rechte hoeken. Die letter zit in het rapport zelf: het portaal haalt niets van buiten op, en een gedownload rapport heeft er geen internet voor nodig. Het blauw van het logo tekent het schild, de grote getallen en de kleine kopjes. De ernst kleurt alleen iets kleins: een blokje, een stip of het teken in het schild.
- **Rustig.** Geen grote gekleurde vlakken en geen zware schaduw. Een getal is gewone tekst in één kleur: er ligt niets overheen, dus er wordt nooit een cijfer afgesneden.
- **Niet overdrijven** geldt hier ook: geen eigen woorden, geen alarm dat het rapport niet zegt.

### Welke scène en welke animatie wanneer

De regels staan op één plek: `RULES` bovenin `story.mjs`. Verander daar een getal en elk rapport volgt.

| Scène | Komt | Kiest uit |
|---|---|---|
| De site | altijd | De naam staat groot op één regel. Langer dan 28 tekens: kleiner, en hij mag over twee regels lopen |
| Het aantal | altijd | 0 punten: alleen het getal. Tot en met 12: een blokje per punt, groot. Tot en met 60: een blokje per punt, klein. Meer: de balk per ernst uit het overzicht |
| Het oordeel | altijd | Zie de tabel hieronder |
| De aanvalsketen | alleen met een bewezen keten | Hoogstens 4 stappen, de rest als "en nog N" |
| Belangrijkste eerst | vanaf 1 punt | 1, 2 of 3 kaarten: de eerste punten van het rapport |
| Wat goed ging | alleen als er aanvallen zijn afgeslagen | Hoogstens 3 bij naam, hoogstens 6 pijlen die op het schild stuiten. Een pijl komt nooit door de tekst: van boven en opzij als de tekst onder het schild staat, van links als hij ernaast staat |
| Het stappenplan | alleen als er klussen zijn | Drie fasen met het aantal klussen, en de eerste klus |
| Naar het rapport | altijd | Het rapport schuift over de intro |

| Zwaarste ernst in het rapport | Beeld van het oordeel |
|---|---|
| kritiek, minstens één bevestigd of deels bevestigd | Schild met een scheur, drie ringen |
| kritiek, alleen vermoedelijk | Schild met uitroepteken (geen scheur: het is niet aangetoond) |
| hoog | Schild met uitroepteken, één tot drie ringen |
| middel | Schild met uitroepteken, een ring bij veel punten |
| laag, of alleen info | Schild met vinkje |
| geen punten | Schild met vinkje en stralen |

Hoeveel ringen er zijn en hoe snel ze gaan, hangt af van het aantal punten met de zwaarste ernst. Kritiek: sterker vanaf 1 en 2 punten. Hoog: vanaf 3 en 6. Middel: vanaf 5 en 12. Laag: vanaf 8 en 20.

### Zo beweegt hij

- In een browser met scroll-tijdlijnen doet CSS alles. Er is geen script nodig, dus de intro werkt ook als het portaal het rapport stil toont, zonder scripts.
- In een andere browser stuurt het script van de kit hetzelfde getal aan. Ook in het portaal: daar draait de eigen code van het rapport.
- Kan geen van beide, of wil de lezer minder beweging, dan staan de scènes stil onder elkaar als samenvatting.
- Bij afdrukken valt de intro weg.

## Het PDF-document

Bij elk rapport hoort een PDF: een eigen document op A4, geen afdruk van de webpagina. De zetter (`pdf.mjs`) leest het klare rapport en zet dezelfde woorden opnieuw: een omslag, een inhoudsopgave, hoofdstukken die op een nieuwe pagina beginnen, elke bevinding met zijn nummer in de marge, de risicokaart als figuur, kopregels en paginanummers.

- **Geen eigen woorden.** De zetter schrijft geen zin zelf. Alleen de paar woorden die een document nodig heeft en een webpagina niet (Inhoud, Pagina, Vertrouwelijk) staan in `pdf/compose.mjs` onder `COPY`.
- **Vaste regels.** Wat er bij hoeveel bevindingen gebeurt staat op één plek: `RULES` in `pdf/compose.mjs`. Een kort rapport toont meer bewijs per punt, een lang rapport minder, en zegt er dan bij dat het volledige bewijs in het interactieve rapport staat.
- **Zonder browser en zonder internet.** Alleen de lettertypen uit `fonts/pdf/` worden gebruikt. Hetzelfde rapport geeft op dezelfde datum hetzelfde bestand.
- **Links blijven binnen het document.** Een link gaat naar een pagina van het document of nergens heen.
- **Talen.** Nederlands, Engels, Duits, Frans, Spaans, Portugees en Italiaans. Voor Chinees hebben de lettertypen geen tekens: dat rapport krijgt geen document en wordt afgedrukt door de browser, zoals voorheen.
- **Controle.** Na het zetten wordt het document nagelopen: elke bevinding staat erin, niets valt buiten de pagina en de lettertypen kunnen de tekst tonen. Een document dat niet klopt wordt niet uitgegeven. Het rapport gaat dan zonder PDF de deur uit, nooit met een kapotte.

Het document reist mee in het rapportbestand zelf, als gegevensblok helemaal aan het eind (`<script type="application/pdf" id="hmw-pdf">`). Een browser voert zo'n blok niet uit. De knop "Bewaar als PDF" in het rapport geeft dat document. Zit er geen in, dan drukt de knop af.

Los een PDF maken kan ook:

```bash
node report-kit/pdf.mjs scans/<scan-id>/rapport.html rapport.pdf
```

## Schrijven in gewone taal

Je schrijft voor een eigenaar van een website, niet voor een beveiligingsexpert. Taalniveau B1.

- **Kort.** Een zin heeft maximaal ongeveer 20 woorden. Elk antwoord bestaat uit één tot drie zinnen.
- **Concreet.** Noem wat iemand ziet en kan doen: "30 e-mailadressen van klanten", niet "PII-exposure".
- **Je-vorm en actief.** "Iedereen kan je klantenlijst lezen", niet "Er is sprake van ongeautoriseerde toegang".
- **Geen em dashes (het lange streepje, U+2014)** en geen emoji's. Gebruik een komma, een dubbele punt of een nieuwe zin.
- **Vaktermen** krijg je niet altijd weg. Zet ze dan in `<span class="term" data-term="id">` en geef ze een uitleg in de woordenlijst (`id="woord-<id>"`). In de titel van een bevinding horen geen vaktermen.
- **Eerlijk over onzekerheid.** Is iets vermoedelijk, zeg dan: "Een scanner meldt dat..., we konden dat zelf niet herhalen."
- **Niet overdrijven.** Geen woorden als "catastrofaal" of "enorm lek". De ernst blijkt uit de feiten.

### Per bevinding drie vragen

| Vraag | Wat erin staat | Voorbeeld |
|---|---|---|
| **Wat is er aan de hand?** (`data-lede`) | Wat iemand kan doen en waar, zonder jargon. Deze tekst staat ook in het zijpaneel van de kaart. | "Wie in de link het nummer met één verhoogt, ziet de bestelling van een andere klant." |
| **Wat kan er misgaan?** | Het gevolg voor het bedrijf of de klant. Noem de AVG als het om persoonsgegevens gaat. | "Iemand heeft in een paar minuten je hele klantenbestand." |
| **Wat moet er gebeuren?** | Wat er moet veranderen, en hoe je kunt testen dat het werkt. | "Test met twee accounts: B mag de bestelling van A niet zien." |

De **titel** is een uitkomst in gewone taal ("De verzendlijst van je nieuwsbrief ligt open"), geen techniek ("IDOR op /api/x"). De techniek staat in het bewijsblok: verzoek, antwoord, oorzaak, technische oplossing en één zin over de beoordeling.

### Vertaalhulp

| Scanner zegt | Rapport zegt |
|---|---|
| Broken access control, unauthenticated | Iedereen kan dit zonder inloggen |
| IDOR | Wie een nummer in de link verandert, ziet gegevens van een ander |
| PII exposure | Persoonsgegevens (e-mail, naam, adres) zijn te lezen |
| Missing rate limiting | Je kunt het eindeloos proberen, er zit geen rem op |
| Missing CSP | Een extra slot op welke scripts mogen draaien ontbreekt |
| Deprecated TLS | Oude versleuteling staat nog aan |
| Open redirect | Je site kan bezoekers doorsturen naar een vreemde site |
| SSRF | Je server laat zich gebruiken om interne adressen op te vragen |
| Information disclosure | De site verraadt interne informatie |
| Input validation | Invoer wordt niet gecontroleerd op de juiste vorm |

## Beoordelen: schade, gemak en ernst

- **Ernst** (`data-sev`): `critical` wordt `kritiek`, `high` wordt `hoog`, `medium` wordt `middel`, `low` wordt `laag` en `info` blijft `info`.
- **Schade** (`data-impact`, 1 tot 5): volgt uit de ernst. Kritiek is 5, hoog 4, middel 3, laag 2, info 1.
- **Gemak van misbruik** (`data-ease`, 1 tot 5): de vuistregel uit `report_html.mjs`:
  - Begin bij 5 voor `access-control`, `auth` en `pii`.
  - Begin bij 4 voor `injection` en `misconfig`, en bij 3 voor de rest.
  - Was er geen inlog nodig? Dan één stap hoger, tot maximaal 5. Wel inlog nodig? Dan één stap lager.
  - Is het punt vermoedelijk? Dan nog één stap lager.

  Wijk af als het bewijs daarom vraagt, bijvoorbeeld als er een script nodig is. Zet de reden in de beoordelingszin (`tech__note`).
- **Zone op de kaart** rekent de kit uit: gemak maal schade. Vanaf 20 is het direct oplossen, vanaf 12 snel, vanaf 6 inplannen, de rest rustig.
- **Nummering:** sorteer op urgentie. Eerst op zone, dan op ernst, dan op gemak. Punt 1 is wat als eerste moet.

## Het stappenplan

- Voeg punten met **dezelfde oorzaak** samen tot één klus, bijvoorbeeld drie beheerpagina's die dezelfde inlogfout hebben.
- Kolommen:
  - **Vandaag:** kritiek en hoog.
  - **Deze week:** middel, plus alles wat minder dan een uur werk is.
  - **Deze maand:** de rest.
- Per klus:
  - een titel met het werkwoord vooraan ("Zet de beheerpagina's op slot"),
  - maximaal twee zinnen,
  - de nummers die de klus oplost (`.ref`),
  - de moeite: klein, middel of groot.
- Zijn er persoonsgegevens uitgelekt, zet er dan een waarschuwing onder: kijk in de logs of iemand de gegevens al heeft opgehaald, en meld een datalek mogelijk binnen 72 uur bij de Autoriteit Persoonsgegevens.

## Privacy en veiligheid

- **Maskeer persoonsgegevens** in het bewijs: `es***@live.nl`, `J*** de V***`, `***` voor adressen. Laat aantallen staan ("30 unieke e-mailadressen").
- Geen wachtwoorden, tokens, sessiecookies of API-sleutels in het rapport, ook niet gedeeltelijk.
- Geen bedragen voor de scan: niet wat de scan of een groter pakket kost, geen budget in dollars of punten, geen aantallen tokens. Het rapport toont alleen welk deel van het budget is gebruikt ("Budget gebruikt: 64%"). Een prijs of factuur van de geteste site mag wel, als bewijs. `no-amounts.mjs` haalt zinnen met een bedrag uit het advies en de agentnotities.
- Het rapport is vertrouwelijk: `noindex` blijft staan en het hoort niet op een openbare plek.

## Technische haken (voor wie de HTML bouwt)

| Haak | Betekenis |
|---|---|
| `details.finding[data-finding]` | Eén bevinding, met de kenmerken `data-n`, `data-ease`, `data-impact`, `data-sev` en `data-status` (`bevestigd` of `vermoedelijk`) |
| `.finding__title`, `.where`, `[data-lede]` | Titel, plek en korte uitleg, gelezen door het zijpaneel van de kaart |
| `[data-matrix]` met `data-y-labels` en `data-x-labels` | De risicokaart. Vijf labels per as, gescheiden door een verticale streep |
| `[data-preview]` met `[data-slot]` | Het zijpaneel naast de kaart |
| `[data-open="n"]` | Knop die punt n opent en ernaartoe springt |
| `[data-filter]`, `[data-expand-all]` | Filter op ernst en alles openklappen |
| `[data-reveal]`, `[data-stagger]`, `[data-enter]` | Vervagen in beeld bij scrollen, een voor een, of bij het laden |
| `[data-count]` | Getal dat optelt |
| `.meter[data-value]` | Schaal van vijf blokjes |
| `[data-term]` met `#woord-<id>` | Vakterm met tooltip uit de woordenlijst |
| `[data-print]` | Geeft het PDF-document dat in het rapport zit. Zit er geen in, dan afdrukken: alle inklapblokken gaan eerst open |
| `.code-wrap > pre.code` | Bewijs met kopieerknop. Kleuren: `c-bad`, `c-ok`, `c-key`, `c-mute` |
| `section.story[data-story]` | De intro. `data-tone` is de zwaarste ernst, `data-level` de sterkte (1 tot 3). Gemaakt door `story.mjs`, niet met de hand |
| `.story__scene[data-scene][data-variant]` | Eén scène van de intro en de gekozen variant |
| `[data-in]`, `[data-story-count]` | Onderdeel van een scène dat in beeld komt, en een getal van de intro dat optelt |
| `[data-notice="coverage"]` | De melding dat de test niet alles heeft nagelopen. De intro neemt de titel over |

## Prompt om een rapport te laten schrijven

Kopieer dit blok naar een AI-assistent. Voeg `voorbeeld.html`, `GIDS.md`, `findings.json` en `scan.json` toe.

```text
Je schrijft een beveiligingsrapport in het Nederlands voor de eigenaar van een website.
Die persoon is geen beveiligingsexpert. Schrijf op taalniveau B1.

Bronnen:
- findings.json: de bevindingen (title, severity, status, category, request,
  response, evidence, impact, rootCause, fix)
- scan.json: gegevens van de scan (url, startedAt, endedAt, steps, spentUsd)
- voorbeeld.html: het sjabloon. Neem de structuur, klassen en data-kenmerken
  exact over.
- GIDS.md: de regels voor taal, beoordeling, stappenplan en privacy.

Lever één bestand op: rapport.src.html, gebaseerd op voorbeeld.html, met:
1. Een eindoordeel van maximaal acht woorden in de h1, met drie korte zinnen
   eronder.
2. Per bevinding een details.finding met de juiste data-n, data-ease,
   data-impact, data-sev en data-status. Volg de vuistregels uit GIDS.md.
   Nummer de bevindingen op urgentie.
3. Per bevinding de drie vragen in gewone taal, met elk één tot drie zinnen.
   Het technische bewijs komt in .tech: verzoek, antwoord, oorzaak,
   technische oplossing en één beoordelingszin.
4. Een stappenplan waarin punten met dezelfde oorzaak zijn samengevoegd tot
   klussen, verdeeld over Vandaag, Deze week en Deze maand.
5. Wat goed ging, de grenzen van de test, een woordenlijst met een item voor
   elke data-term, en Over dit rapport met de scangegevens.
6. Kloppende aantallen in de cijfers, de ernstbalk, de filters en de knoppen.

Harde regels:
- Nooit een em dash (U+2014) en nooit emoji's.
- Maskeer elk e-mailadres, elke naam en elk adres in het bewijs (es***@live.nl).
  Neem geen wachtwoorden, tokens of cookies op.
- Geen vaktermen in titels. Elke vakterm in lopende tekst krijgt een
  data-term met een uitleg in de woordenlijst.
- Verzin niets. Staat iets niet in de bronnen, laat het dan weg.
  Vermoedelijke punten noem je eerlijk vermoedelijk.
- Noem nooit wat de scan of een pakket kost: geen bedragen, punten of
  aantallen tokens van de scan.
- Voeg geen secties, kaarten of grafieken toe die niet in voorbeeld.html
  staan. Minder is meer.
- Laat het blok tussen story:start en story:end weg. Die intro wordt bij het
  bundelen gemaakt uit jouw rapport.

Geef daarna een lijst van wat je hebt samengevoegd of weggelaten, en waarom.
```

## Controlelijst voor je deelt

- [ ] Geen em dash: `grep -c "$(printf '\342\200\224')" rapport.html` geeft 0.
- [ ] Geen volledige e-mailadressen, namen of adressen in het bewijs, alleen gemaskeerde.
- [ ] Geen bedrag voor de scan of een pakket: geen dollars, geen punten, geen tokens.
- [ ] Elke `data-term` heeft een `id="woord-..."` in de woordenlijst.
- [ ] De aantallen kloppen: kop, cijfers, ernstbalk, filters, "Alle N bevindingen" en het stappenplan.
- [ ] De intro staat erboven en zegt hetzelfde als het rapport: aantal, oordeel en eerste klus.
- [ ] Elke `.ref` en elke `data-open` wijst naar een bestaand punt.
- [ ] Geopend op een telefoon: niets schuift horizontaal.
- [ ] Afdrukvoorbeeld: alles klapt open, de bovenbalk en de intro verdwijnen.
- [ ] Het PDF-document geopend: omslag, inhoud en elke bevinding staan erin, en niets is afgesneden.
