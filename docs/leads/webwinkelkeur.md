# Lead: WebwinkelKeur (Valued Shops) — veilig browsen badge / periodieke scans

- **Status:** open — antwoord op hun reactie nog versturen; daarna wachten op antwoord / gesprek.
- **Contact:** Ismail, Product Owner WebwinkelKeur (Valued Shops) — per mail via info@webwinkelkeur.nl.
- **Onze mail:** maandag 14 december 2026, 13:20 CET (koude mail naar info@webwinkelkeur.nl).
- **Hun reactie:** 18 december 2026, 16:25 CET (Ismail).
- **Notitie bijgewerkt:** 19 december 2026.
- **Eigenaar:** Max.

## Samenvatting van hun antwoord

- **BASIS "veilig browsen"-badge:** daar komen wij niet tussen. Alle leden krijgen die automatisch via
  WebwinkelKeur's eigen malware- en SSL-controle. Een losse test levert geen extra badge op.
- **SUPER "veilig browsen"-badge:** een domein moet **minimaal wekelijks** gescand worden, zonder open
  medium- of high-risk bevindingen. WebwinkelKeur moet die status **per domein zelf kunnen controleren**,
  het liefst via een **koppeling of een openbare statuspagina**.
- **Kosten/voorwaarden voor leveranciers:** daar zeggen ze nu nog niets over; dat bespreken ze pas als
  een scan aan de eisen voldoet.
- **Open deur:** "Als jullie in de toekomst periodieke scans zullen aanbieden hoor ik dat graag."

Kortom: geen afwijzing van de aanpak, maar een specificatie van de lat — en het is een **monitoring-
product**, niet een eenmalige test.

## Wat de markt eromheen doet (context)

WebwinkelKeur heeft voor die wekelijkse scan al jaren een vaste partner: **Trust Guard**. Publiek
(WebwinkelKeur-blog 27 mei 2021, Trust Guard-blog bijgewerkt 2026):

- Wekelijks scannen → **SUPER** veilig browsen badge; lagere frequentie → **BASIS** badge; geen medium/
  high-risk issues.
- **Huidige lijstprijzen Trust Guard** (19-12-2026, jaarbetaling;
  <https://www.trustguard.eu/nl/oplossing/prijzen/>): **wekelijks € 20/mnd** (52 scans/jaar),
  dagelijks € 25/mnd (365 scans), maandelijks € 15/mnd (12 scans), per kwartaal € 10/mnd (4 scans),
  handmatig € 5/mnd (10 scans), Online SAQ € 0/mnd. Inbegrepen: automatische scans, 10 extra
  handmatige scans, gratis trustmark, rapportage (GDPR, PCI, OWASP, NIS2, ISO 27001, HIPAA, SOx),
  SSL-scan, malwarescan en Online SAQ. Korting bij een contract van 2 of 3 jaar.
- WebwinkelKeur-leden kregen in de oude aanbieding 25% korting op de eerste factuur en 15% bij
  verlenging; "een wekelijkse security scan van Trust Guard kost **€ 165 voor het eerste jaar**"
  (≈ € 13,75 per maand). De lijstprijs is dus € 20/mnd; dat is ≈ € 4,60 per wekelijkse scan.
- WebwinkelKeur noemde Trust Guard indertijd "een duidelijke winnaar" na een gebruikersonderzoek; er was
  kritiek op de rapportage ("Er is nog wel verbetering mogelijk wat betreft de manier waarop de gevonden
  issues gerapporteerd worden"). Onze rapportering in gewone taal met bewijs en oplossing is daar een
  mogelijke onderscheider, maar de badge-eis zelf vraagt alleen "wekelijks scannen, geen open medium/
  high".

Bronnen:

- <https://www.webwinkelkeur.nl/blog/webwinkelkeur-trustguard-bespaar-op-je-security-scan/>
- <https://www.trustguard.eu/nl/blog/webwinkelkeur-adviseert-trust-guard/>
- <https://www.trustguard.eu/nl/oplossing/prijzen/>

## Analyse: wat betekent dit voor ons?

1. **BASIS is dicht.** Onze eenmalige tests (€ 249 / € 990 / € 2.490) leveren via dit kanaal geen badge
   op. Deze lead is alleen kansrijk als we iets **periodieks** aanbieden.
2. **SUPER vraagt een nieuwe productlijn:** wekelijkse planning per domein, abonnementen/periodieke
   facturatie, een "open/opgelost"-status per bevinding, een hertest-flow, een publieke statuspagina of
   API-koppeling, en support/uptime. In het portaal staat periodiek werk nu alleen "op aanvraag"; er is
   geen scheduler en geen abonnement in de portal (`docs/TODO.md`: "Scheduled recurring assessments" is
   open).
3. **Prijsdruk.** De badge-markt zit op € 20/mnd lijstprijs per webshop (Trust Guard wekelijks;
   ≈ € 13,75/mnd met de oude WebwinkelKeur-korting). Onze Quick scan heeft intern een kostencap van
   ~€ 20; wekelijks full-budget zou ~€ 86 kostprijs per maand zijn, nog zonder abonnementen,
   statuskoppeling en support (zie de kostprijsanalyse hieronder). Voor de badge-eis volstaat
   waarschijnlijk een veel lichtere scanner; daar zit de zittende partij goedkoop. Onze kracht (AI-agents,
   bewezen bevindingen, rapport in gewone taal) past beter bij eenmalige tests of een premium tier.
4. **Geen commitment vooraf.** "Over kosten of voorwaarden voor leveranciers kan ik nu nog niets zeggen.
   Dat bespreken we pas als een scan aan deze eisen voldoet." Dat is klassiek "bouw het eerst maar, dan
   zien we wel". Niet blind voor één keurmerk bouwen.
5. **Wel een gratis specificatie van een marktbehoefte:** continue controle + aantoonbare status per
   domein. Als we de monitoringkant op willen, is dit een serieuze deur (en mogelijk ook interessant voor
   andere keurmerken/hostingpartijen).

## Kostprijsanalyse: kan een wekelijkse scan uit? (19-12-2026)

Aanleiding: "we zouden best een scan kunnen maken voor x dollar per week en daar een veelvoud voor
vragen." Dat kan in principe; het hangt af van x en van het prijsniveau dat de badge-markt aankan
(Trust Guard: € 20/mnd lijst, ≈ € 13,75/mnd met de oude WebwinkelKeur-korting → ≈ € 4,60 per
wekelijkse scan).

**Wat een scan ons nu kost (gemeten op productie):**

- Twee complete Quick/RECON-runs (ikmaakwebbys, poortgenoten; 14-12; Flash 1.0): ~5,7–5,8M input,
  ~1,5M output, ~84–85M cache-read; `internalCostCents` € 18,03–18,07 (cap € 19,92); ~1.500–1.800
  stappen. Vier benchmark-Quick-runs (13-12): **$ 19,2–19,7** providerkosten per run, 1.501–1.756
  stappen, 5–7 rondes, ~80 minuten; cache-read is de grootste kostenpost.
- Sinds **Flash 1214** (16-12) zijn de tarieven 2× (input $ 1,60/M, output $ 3,20/M, cache $ 0,30/M):
  dezelfde tokens kosten ~€ 36–39; de cap van € 19,92 wordt dus rond de helft van de tokens/stappen
  bereikt. Reken op **~€ 0,023 per agent-stap** (oud: ~€ 0,011).
- Een volledige Quick-scan wekelijks = **~€ 19,90 per week = ~€ 86 per maand kostprijs**. Bij de
  gebruikelijke factor 10–12,5× wordt dat ~€ 860–1.080/mnd; zelfs bij 3× nog ~€ 260/mnd. Dat past
  niet bij een badge-markt van € 20/mnd.

**Prijsruimte bij 10× kostprijs** (per week / aantal agent-stappen dat je dan kunt budgetteren):

| Prijs per maand (ex. btw) | Kostprijs per week | Agent-stappen per week (~€ 0,023/stap) |
|---:|---:|---:|
| € 20 (Trust Guard-niveau) | € 0,46 | ~20 |
| € 29 | € 0,67 | ~29 |
| € 49 | € 1,13 | ~49 |
| € 79 | € 1,82 | ~79 |
| € 99 | € 2,28 | ~99 |
| € 149 | € 3,44 | ~150 |

Een volledige Quick-scan (~1.500–1.800 stappen) past dus alleen bij een prijs van ~€ 860+/mnd (10×),
of je moet een veel lagere marge accepteren. Voor een wekelijkse badge-scan zijn er drie varianten:

1. **Lichte wekelijkse monitor (nieuw product):** grotendeels deterministische controles
   (crawl/sitemap, TLS, headers, blootliggende bestanden/panelen, bekende CVE's via nuclei,
   basis-misconfiguraties) plus een kleine AI-triage/samenvatting; geen volledige agent-swarm.
   Kostprijs mikken op **€ 0,30–€ 1,50 per run** (€ 1,50–€ 6,50/mnd) → bij 8–12× een prijs van
   **€ 19–€ 49/mnd**. Concurreert direct met Trust Guard, met als onderscheid: bewijs, rapport in
   gewone taal, delta t.o.v. vorige week, snelle opvolging. Vereist bouwwerk: monitorprofiel,
   abonnementen, open/opgelost-levenscyclus, hertest, statuspagina/API.
2. **Premium wekelijkse mini-pentest (agent-scan, klein budget):** bv. $ 2–5 budget per week
   (80–200 stappen) → kostprijs € 1,80–€ 4,60/week; prijs **€ 79–€ 149/mnd** (10–12×). Voor grotere
   shops die meer willen dan een scanner; niet voor de prijsbewuste badge-koper. Eerst meten of
   80–200 stappen genoeg opleveren (1–2 testruns met budget $ 1–3 op een eigen domein).
3. **Hybride:** wekelijks licht (variant 1) + maandelijks/kwartaal een diepere agent-scan als upgrade.

**Conclusie:** het idee klopt, maar niet met de huidige volledige agentscan voor € 20–€ 49/mnd. Wil je
deze markt in, ontwerp dan een aparte, veel lichtere "wekelijkse controle" (of positioneer de
agent-scan als premium op € 99+/mnd). Valideer eerst de kwaliteit van een mini-budget-scan en de
bereidheid om te betalen (pilot 5–10 leden) voordat je de monitor bouwt.

## Advies: wat nu verstandig is

- **Nu niet blind bouwen voor WebwinkelKeur.** Eerst kort en zakelijk reageren, de eisen ophalen en een
  gesprek van 15–20 minuten aanvragen. Geen prijs noemen, geen koppeling toezeggen, niet "we gaan het
  bouwen" beloven. (Volgens de kostprijsanalyse hierboven kan alleen een lichte monitor of een premium
  mini-pentest uit; de volledige Quick-scan is te duur voor € 20–€ 49/mnd.)
- **Eerst antwoorden krijgen op:**
  1. Wat moeten jullie per domein precies zien en in welke vorm (openbare statuspagina, API-koppeling of
     beide; bestaande standaard qua velden/frequentie/formaat)?
  2. Wat is jullie definitie van "open medium/high" (onze rapportindeling of eigen norm)? Hoe lang mag een
     medium/high openstaan voordat de badge vervalt of gepauzeerd wordt?
  3. Wat bij een betwiste bevinding of false positive: is een hertest nodig om iets als opgelost te
     markeren?
  4. Aantallen/volume het eerste jaar; wie betaalt (webshop rechtstreeks of WebwinkelKeur koopt in);
     komen we naast bestaande aanbieders op de lijst of zoeken ze vervanging?
  5. Is een pilot met 5–10 leden bespreekbaar als de techniek staat?
- **Als monitoring op de roadmap komt:** begin klein als upsell op bestaande klanten (bv. periodieke
  hercontrole van eerdere bevindingen met statusoverzicht; onze report-context seedt routes al op eerdere
  bevindingen, dus een gerichte hertest is goedkoper), en pas daarna een lichte "wekelijkse
  controle"-tier met statuspagina/koppeling richting keurmerken. Eerst een pilot of afspraak over
  volume/vergoeding/vermelding, dan pas groot bouwen.
- **Niet doen:** gratis wekelijkse scans of een koppeling toezeggen om op "de lijst" te komen; niet
  meegaan in "eerst bouwen, dan over kosten praten".

## Onze oorspronkelijke mail (14 december 2026, 13:20 CET)

> Beste WebwinkelKeur,
>
> Op jullie pagina over zekerheidsbadges staat dat leden ook een andere securityscan kunnen melden, en
> dat jullie die mogelijk aan de lijst toevoegen. Daarom deze mail.
>
> Wij zijn hackmywebsite.ai (Nerd B.V., Almere). We testen websites en webshops op beveiliging, tegen
> een vaste prijs: een Snelle scan van € 249 en een Pentest van € 990, exclusief btw. De tests worden
> uitgevoerd door AI-agents. De eigenaar bewijst eerst dat de site van hem is, en krijgt daarna een
> rapport in gewone taal, met bij elke bevinding het bewijs en de oplossing. Een voorbeeld staat op
> <https://hackmywebsite.ai/nl/sample-report>.
>
> Wij willen graag dat een test van ons meetelt voor de badge "veilig browsen". Drie vragen:
>
> Aan welke eisen moet een scan voldoen om op jullie lijst te komen?
> Hoe willen jullie kunnen nagaan dat de shop van een lid is getest: een pagina die jullie kunnen
> openen, of een koppeling?
> Zijn er kosten of voorwaarden voor de leverancier?
>
> Voor de duidelijkheid: wij doen een test op één moment, geen doorlopende scan. Voor de SUPER-badge,
> met een wekelijkse controle, komen we nu dus niet in aanmerking.
>
> Ik hoor graag met wie ik hierover het beste kan praten.
>
> Met vriendelijke groet,
>
> Max Nieuwenhuijs
> hackmywebsite.ai
> info@hackmywebsite.ai · (+31) 6 10 71 26 55

## Hun antwoord (18 december 2026, 16:25 CET, Ismail — Product Owner, WebwinkelKeur Valued Shops)

> Beste Max,
>
> Bedankt voor je voorstel.
>
> Op dit moment voegen we jullie test niet toe aan de lijst. Al onze leden krijgen de BASIS veilig
> browsen badge automatisch via onze eigen malware- en SSL-controle, dus een losse test levert geen
> extra badge op. Voor de SUPER badge moet een domein minimaal wekelijks gescand worden, zonder open
> medium- of high-risk bevindingen. Wij moeten die status per domein zelf kunnen controleren, het liefst
> via een koppeling of een openbare statuspagina.
>
> Over kosten of voorwaarden voor leveranciers kan ik nu nog niets zeggen. Dat bespreken we pas als een
> scan aan deze eisen voldoet.
>
> Als jullie in de toekomst periodieke scans zullen aanbieden hoor ik dat graag. Ik wens je een alvast
> fijn weekend toe.
>
> Met vriendelijke groet,
>
> Ismail
> Product Owner
> WebwinkelKeur Valued Shops

## Concept-antwoord (nog te versturen)

Aan: info@webwinkelkeur.nl
Onderwerp: Re: veilig browsen badge / periodieke scans

> Beste Ismail,
>
> Dank voor je duidelijke antwoord. Helder: een losse test voegt niets toe aan de BASIS-badge, en voor de
> SUPER-badge is een wekelijkse controle nodig met een status die jullie zelf per domein kunnen
> controleren.
>
> Periodieke tests bieden wij nu op aanvraag aan; ik kijk of we daar een vaste, wekelijkse variant van
> kunnen maken: een wekelijkse scan per domein, met een openbare statuspagina of een koppeling waarmee
> jullie zelf zien wanneer er voor het laatst is gescand en of er nog open medium/high-bevindingen zijn.
> Voordat we dat verder uitwerken, wil ik graag de eisen goed snappen. Kun je aangeven:
>
> 1. Wat moeten jullie per domein precies kunnen zien, en in welke vorm: een openbare statuspagina, een
>    API-koppeling of allebei? Is er al een standaard (velden, frequentie, formaat) waar jullie nu mee
>    werken?
> 2. Hoe definiëren jullie "open medium/high"? Gaan jullie uit van de indeling in het scanrapport, of
>    hebben jullie een eigen norm? En hoe lang mag zo'n bevinding openstaan voordat de badge vervalt of
>    gepauzeerd wordt?
> 3. Wat gebeurt er als een bevinding wordt betwist of een false positive blijkt: is een hertest nodig om
>    iets als opgelost te markeren?
> 4. Hoeveel leden/domeinen zouden het eerste jaar meedoen, en is de bedoeling dat de webshop
>    rechtstreeks bij ons afneemt of dat WebwinkelKeur de scans inkoopt? Kunnen jullie je voorstellen dat
>    wij naast de bestaande aanbieders op de lijst komen, of zoeken jullie een vervanging?
> 5. Zou een pilot met een handvol leden (bijvoorbeeld 5 tot 10) bespreekbaar zijn als de techniek staat?
>
> Ik denk dat een kort gesprek van 15-20 minuten sneller duidelijk maakt wat jullie precies nodig
> hebben dan heen-en-weer mailen. Laat je weten wanneer dat schikt? Anders neem ik over een paar weken
> contact op zodra er meer te laten zien is.
>
> Met vriendelijke groet,
>
> Max Nieuwenhuijs
> hackmywebsite.ai
> info@hackmywebsite.ai · (+31) 6 10 71 26 55
