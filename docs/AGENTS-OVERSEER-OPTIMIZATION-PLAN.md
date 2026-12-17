# Technisch verbeterplan — agents, workers en de Overseer

Status: 2026-12-17. Het plan hieronder is de analyse van die ochtend; **P2 tot en met P8 zijn
dezelfde dag gebouwd** (zie "Stand van zaken"). P1 en P9 zijn door de eigenaar afgewezen en niet
aangeraakt. Basis: lezing van `swarm.mjs`,
`runner.mjs`, `worker/worker.mjs`, `worker/scan-adapter.mjs`, `worker/engine-start.mjs`,
`coverage.mjs`, `dsh-runtime.mjs`, `docs/OVERSEER.md`, `docs/overseer-competition.md`,
`docs/PREMIUM-AGENTS.md`, en de contract-tests `apps/web/tests/unit/{home-team,premium}.test.mjs`
en `overseer-selftest.mjs`.

Doel: de scan-motor (de specialist-lanes) en vooral de **Overseer** (de gate) scherper, goedkoper
en robuuster maken, zonder de twee garanties aan te tasten die het product zijn: **precisie**
(geen onbewezen claim in het rapport) en **fail-closed** levering.

---

## Stand van zaken (2026-12-17)

| Punt | Besluit | Wat er staat |
|---|---|---|
| P1 gate-model | **afgewezen** door de eigenaar | niets gewijzigd |
| P2 stille recall-verlies | gebouwd, anders dan hieronder beschreven | zie "P2 zoals gebouwd" |
| P3 verdicts meenemen | gebouwd | verdict-ledger in het geheugen van het swarm-proces (`claimHash`, `standingVerdict`); een ongewijzigde claim wordt één keer herbewezen; een afgekeurde claim die ongewijzigd terugkomt wordt niet opnieuw voorgelegd |
| P4 mid-run cadans | gebouwd | eerste audit na ronde 2, daarna bij ≥ 4 wachtende claims (`MIDRUN_MIN_OPEN`); alle audits delen 40% van de reserve; geen audit als de swarm toch stopt |
| P5 één sequentiële gate | gebouwd in de goedkope vorm | de gate schrijft verdicts tussendoor weg; de final gate gaat in maximaal twee verse passes (lege context) verder met wat over is (`MAX_GATE_FOLLOWUPS`). Parallelle segmentatie is niet gebouwd |
| P6 engine-default | gebouwd | `HMW_SCAN_ENGINE` onbekend of leeg = swarm; `agent` alleen op naam, met een waarschuwing in het log |
| P7 I/O op het hete pad | gebouwd | `scan.json` hooguit 1×/s per gemeten stap (`saveSoon`), coverage-log alleen opnieuw gelezen als hij groeide, stderr van een lane begrensd |
| P8 doc-drift | gebouwd | capaciteit (256 / ×3 / 32 rondes) en de verouderde selftest-aantallen in de docs |
| P9 rival default | **afgewezen** door de eigenaar | niets gewijzigd |

### P2 zoals gebouwd

Het plan stelde voor een onbeoordeelde high/critical als `SUSPECTED` in het rapport te houden. Bij
het bouwen bleek dat twee dingen te raken die niet in het plan stonden: de schoon-regel van de
portal (`isCleanResult` in `apps/web/src/lib/pricing.ts`) rekent een vermoedelijke high/critical
als "niet schoon", dus volle pakketprijs op een claim die niemand herbewees; en de site zegt in
alle talen dat elke high en critical claim is gereproduceerd voordat hij het rapport haalt. Dat is
een productbesluit en geen bouwdetail, dus het is **niet** gebouwd. Wat er wel staat, pakt het
verlies bij de bron aan:

1. de gate krijgt de wachtende claims op ernst, de zwaarste eerst;
2. een pass verwijdert niets meer wat hij niet haalde: het blijft op tafel voor de volgende pass
   (vroeger gooide ook de kleine mid-run pass alles weg waar hij niet aan toekwam);
3. de final gate gaat in verse passes verder zolang er budget is;
4. pas bij het sluiten van de gate verdwijnt wat niemand beoordeelde, en de run zegt het hardop:
   `state.overseer.unjudgedRemoved = {total, highOrCritical}`, een regel in het worker-log en een
   regel in het dossier.

De dynamische reserve (laag 3 van P2) is niet gebouwd: de vervolg-passes gebruiken wat de
exploratie onbesteed liet, zonder aan `OVERSEER_SLICE` (en dus aan de Elite-prijs) te komen.

### Bijvangst

- `mergeReport` nam een `id` of een `overseer`-veld over dat een lane meestuurde. Verdicts worden op
  id gematcht, dus een claim kon zo het verdict van een andere finding erven. De harness nummert nu
  zelf en alleen de gate schrijft een verdict.
- Een gate die zijn werk deed werd vastgelegd, en aan de klant getoond, als "terminated: no report
  produced", omdat zijn rapport in het verdict-bestand staat en niet in zijn slotbericht.
- `advisor.mjs` crashte op elke run (`prior is not defined`, sinds commit `eeed5bb`), wat de
  rapport-pipeline blokkeert. Twee regels; `worker/report-scripts.test.mjs` is weer groen.
- Nieuw: `swarm-gate-selftest.mjs` draait hele swarm-runs op een nagespeelde DSH-agent.

### Open

- Het beleid voor een high/critical die bij het sluiten van de gate nog steeds geen verdict heeft:
  nu weg uit het rapport (en geteld). Behouden als vermoedelijk raakt afrekening en sitetekst.
- Als de portal de budget-uitputting meldt (`state.wrapUp`) stopt de adapter de swarm en slaat de
  final gate over; het rapport wordt dan gebouwd op bevindingen die alleen de deterministische
  verifier zagen. Bestond al; niet aangeraakt.
- `runner.mjs` (de enkele agent, alleen ontwikkeling) schrijft `scan.json` nog bij elke stap.

---

## 0. Leeswijzer: wat NIET stuk mag (contract-guardrails)

Elk voorstel hieronder noemt expliciet wat meeverandert. Dit zijn de harde koppelingen die nu al
in tests zijn vastgelegd; ze breken luid, en dat is de bedoeling:

| Guardrail | Pint vast | Breekt bij |
|---|---|---|
| `apps/web/tests/unit/home-team.test.mjs` | Roster per tier (`selectRoster`), dat Mapper/Access/Injector in élke test zitten, Impact (exploiter/chain) alleen in DEEP, de Overseer-brief-zinnen, `overseer.leader`, en dat de website-copy (`messages/*.json` → `swarmRoles`) exact klopt — over **33 taalbestanden** | wijziging van roster-logica, lane-ids, Overseer-briefzinnen of de budget-split-identifiers (`OVERSEER_SLICE`, `exploreCapUsd = budgetUsd * split.explore`) |
| `apps/web/tests/unit/premium.test.mjs` | Elite-uplift = `(1 - OVERSEER_SLICE) + OVERSEER_SLICE * ELITE_GATE_MULTIPLIER` = **exact 1.45**, en de drie Elite-prijzen = basisprijs × 1.45 | elke wijziging aan `OVERSEER_SLICE` of `ELITE_GATE_MULTIPLIER` → prijzen herrekenen + test bijwerken |
| `overseer-selftest.mjs` (101 checks) | `applyOverseerReport`-enforcement, roster-tiers, dynamische budgetshares, `capacityFor()` (o.a. `agentCap(500)===256`, `agentCap(20)>=40`), dedup-folding, verdict-grammar | wijziging aan gate-enforcement, roster, `capacityFor`, merge-logica |
| `worker/engine-start.test.mjs` | mode-forwarding `recon`/`pentest` (nooit `swarm`) | wijziging aan `swarmEngineArgs` |
| `docs/OVERSEER.md`, `INSTRUCTIONS.md §7.6` | mens-leesbare beschrijving | moet met elke constante-wijziging mee (zie P8) |

Regel: raak je een vastgepinde constante aan, dan is "test + copy + docs bijwerken" onderdeel van
de taak, niet een nazorg.

---

## 1. Kostenfeiten die de Overseer-keuzes sturen

Lijstprijzen per 1M tokens (`pricing.orca-flash.json`, `pricing.orca-ultra.json`):

| Bucket | Flash 1214 | Ultra 1.0 | Ultra ÷ Flash |
|---|---:|---:|---:|
| input | $1.60 | $5.00 | 3.13× |
| output | $3.20 | $10.00 | 3.13× |
| cacheRead | $0.30 | $0.75 | 2.50× |

**Ultra kost ~3× Flash per token.** Dat is de hele reden dat `ELITE_GATE_MULTIPLIER = 4`: een
gate-reserve van 15% USD op Ultra-prijzen zou maar ~⅓ van de Flash-tokens kopen, dus wordt de
reserve ×4 geprijsd zodat de Ultra-gate ongeveer evenveel (iets meer) werk kan doen als een
Flash-gate. Dit feit is cruciaal voor P1: "gate op Ultra" is nooit gratis.

De budgetstructuur van één run (`swarm.mjs`):

- exploration: `EXPLORE_BUDGET_FRACTION = 0.85` (hard plafond), per lane `weight / Σweight * 0.85`
- Overseer-reserve: `OVERSEER_SLICE = 0.15`, waarvan mid-run max `OVERSEER_MID_RUN_SHARE = 0.4`
- Elite: gate-reserve ×4, uplift 1.45 op de pakketprijs

---

## OVERSEER-CLUSTER (P1–P5)

## P1 — Gate-model: sterker model wáár de beslissing valt

**Probleem.** Bij normale (niet-Elite) runs draait de Overseer op Flash, hetzelfde model als de
lanes (`swarm.mjs:939` `gateModel = state.premium && role.id === 'overseer' ? 'ultra' : 'flash'`;
`:965` `launch = state.premium ? dshLaunchFor(gateModel) : dshLaunch()`; `:1008` idem voor de
kostenmeter). De gate is precies het punt waar precisie wordt beslist, en het is het onderdeel dat
nu tegen de JSON-betrouwbaarheidsgrens van Flash aanloopt (vandaar `repairJsonText` `:613` en de
bestand-gebaseerde `verdict.mjs`). Een sterker gate-model is daarmee de hoogste kwaliteitshefboom,
én goedkoper dan betere lanes omdat de gate maar ~15% van het budget is.

**Maar (zie §1):** Ultra is ~3× Flash/token. Een vaste 15%-reserve op Ultra = ~⅓ van de re-proof
tokens → mínder herbewijzen, wat de gate juist verzwakt. "Gate op Ultra voor alle runs" is dus een
prijs/kosten-beslissing, geen gratis vlag.

**Drie varianten, oplopend in kosten:**

- **P1a — Hybride triage (aanbevolen).** Houd de gate-triage op Flash, maar herbewijs álleen de
  high/critical findings op Ultra. Concreet: `runOverseerPass` splitst in twee child-agents — een
  Flash-pass die alle verdicts geeft behalve de high/crit-reproducties, en een korte Ultra-pass die
  alleen de high/crit-claims herbewijst. Of eenvoudiger: één gate-agent, maar `dshLaunchFor('ultra')`
  alleen voor de final pass van runs die ≥1 high/critical finding op tafel hebben, met een iets
  opgehoogde reserve voor die runs. Kosten blijven beperkt omdat high/crit meestal een handvol
  findings zijn.
- **P1b — Volledige Ultra-gate op alle runs.** `gateModel` altijd `'ultra'`, reserve ophogen naar
  ~0.15×3 om de tokenhoeveelheid te behouden → internal cost stijgt → pakketprijs/clean-fee
  herijken. Dit raakt `premium.test.mjs` niet direct (dat is de Elite-uplift), maar wel het
  kostenmodel (`docs/COST-MODEL.md`, `internalCapCents` in `apps/web/src/lib/pricing.ts`).
- **P1c — Niets aan het model, wel aan structuur.** Verbeter alleen de betrouwbaarheid via P5
  (segmentatie) en laat het model Flash.

**Code-schets P1a:**
```js
// runAgent(): gate-model niet alleen aan premium koppelen
const wantUltraGate = role.id === 'overseer' &&
  (state.premium || (state.gateUpgrade && hasHighOrCritical(dir)));
const gateModel = wantUltraGate ? 'ultra' : 'flash';
const launch = (wantUltraGate || state.premium) ? dshLaunchFor(gateModel) : dshLaunch();
const metered = wantUltraGate ? costFor('ultra', usage)
             : (state.premium ? costFor(gateModel, usage) : costOf(usage));
```

**Wat meeverandert:** kostenmeter-pad (`costFor` i.p.v. `costOf` ook voor niet-premium gate),
reserve-berekening, `docs/OVERSEER.md` "Budget reserve", `docs/COST-MODEL.md`. `premium.test.mjs`
blijft intact zolang `OVERSEER_SLICE`/`ELITE_GATE_MULTIPLIER` niet wijzigen.

**Risico:** reserve te krap → gate haalt niet alle high/crit (zie P2); mitigatie = P1a samen met P2.
**Inspanning:** P1a = M, P1b = M + prijsbesluit, P1c = al gedekt door P5.
**Prioriteit:** hoog (P1a).

---

## P2 — Gate die zonder budget valt, verwijdert echte findings stil

**Probleem.** De Overseer moet één verdict per finding geven; elke finding waar hij niet aan
toekomt wordt als `unaudited` **verwijderd** uit `findings.json` (`swarm.mjs:1323-1337`;
`docs/OVERSEER.md`: "A missing verdict is a removal"). Bij een grote run (bv. 40 findings) met een
krappe reserve betekent dat: de findings die de gate niet haalt verdwijnen — ook een echte
critical die toevallig achteraan stond. Dit optimaliseert precisie ten koste van recall, precies
waar de klant (Deep/Pentest) voor betaalt.

**Bewijs van de volgorde-afhankelijkheid:** de prompt instrueert "highest-severity first"
(`swarm.mjs` overseerPrompt), maar de findings worden in `findings.json`-volgorde aan de gate
gegeven (`findingsText`, `:828`), niet gesorteerd op severity. Wie als laatste gemerged werd, staat
achteraan, ongeacht severity.

**Voorstel (drie lagen, cumulatief):**

1. **Sorteer de lijst voor de gate op severity** (critical → info) in `overseerPrompt`, zodat de
   duurste/belangrijkste reproducties zeker eerst een verdict krijgen als het budget opraakt.
   ```js
   const ordered = [...findings].sort((a,b) => severityRank(b.severity) - severityRank(a.severity));
   ```
2. **Verwijder niet stil bij time-out.** In `applyOverseerReport`: een `unaudited` finding met
   severity high/critical niet hard verwijderen, maar behouden als `SUSPECTED` met
   `overseer = {verdict:'UNAUDITED', why:'gate liep uit budget vóór herbewijs'}` en het aan de
   deterministische `verify_claims.mjs`-backstop overlaten. Low/info blijven wél verwijderen (die
   mogen goedkoop sneuvelen). Dit verschuift het beleid van "bij twijfel weg" naar "high/crit bij
   twijfel gemarkeerd behouden".
3. **Reserve laten meeschalen met het aantal findings.** `OVERSEER_SLICE` is nu vast 0.15. Maak de
   gate-reserve `max(0.15, min(0.30, baseReserve + k * findingsCount))` zodat een run met veel
   claims meer herbewijs-budget krijgt. (Let op: dit raakt de Elite-uplift-afleiding niet zolang de
   Elite-berekening op de *base* `OVERSEER_SLICE` blijft; anders breekt `premium.test.mjs`.)

**Wat meeverandert:** `applyOverseerReport`-verwijderpad, `overseerPrompt`-sortering, mogelijk de
reserve-constante (dan premium-afleiding ontkoppelen van de dynamische reserve), `docs/OVERSEER.md`
"Verdicts"/"Limitations", `overseer-selftest.mjs` (de unaudited-removal-check moet de nieuwe
high/crit-uitzondering kennen).
**Risico:** laag — precisie blijft beschermd (SUSPECTED, niet CONFIRMED; de deterministische gate
blijft). Het is puur recall-herstel voor betaalde runs.
**Inspanning:** M. **Prioriteit:** hoog. Combineert met P1a.

---

## P3 — Final pass doet het mid-run-werk over

**Probleem.** De final pass beoordeelt álles opnieuw vanaf nul, inclusief findings die de mid-run
pass al PROVEN verklaarde en die sindsdien niet veranderden (`swarm.mjs:1709` → `runOverseerPass('final')`
met `current = readFindings(dir).findings`, alle findings). PROVEN-findings dragen al
`finding.overseer = {verdict, why, reproduced}` uit de mid-run pass. Nu worden ze onnodig opnieuw
met live requests herbewezen → dubbel netwerk + tokens uit de schaarse reserve.

**Voorstel — carry-forward van ongewijzigde verdicts.**

1. Geef elke finding een `evidenceHash` bij merge (`mergeReport`), zodat "onveranderd sinds de
   mid-run pass" detecteerbaar is.
2. In `overseerPrompt` (final): markeer findings die al een mid-run-`overseer.verdict` hebben én
   wiens `evidenceHash` gelijk is als "al herbewezen — alleen opnieuw bekijken bij twijfel;
   besteed je budget eerst aan findings zónder verdict".
3. In `applyOverseerReport`: als de final pass voor zo'n finding géén nieuw verdict geeft, val terug
   op het mid-run-verdict in plaats van verwijderen (dit is de uitzondering op P2's "unaudited =
   SUSPECTED/weg").

**Eenvoudiger variant (als evidenceHash te fragiel is):** laat de inhoud ongemoeid en herorder
alleen — onbeoordeelde/nieuwe findings eerst in de final-prompt, met de instructie "mid-run-PROVEN
mag je overnemen tenzij het bewijs is gewijzigd". Geen hash nodig, minder garantie.

**Risico:** een mid-run-PROVEN die een latere ronde heeft tegengesproken zou blijven staan →
mitigatie is juist de `evidenceHash`-check (alleen carry-forward bij identiek bewijs).
**Wat meeverandert:** `mergeReport` (hash toevoegen), `overseerPrompt`, `applyOverseerReport`,
`docs/OVERSEER.md` "Schedule". **Inspanning:** M. **Prioriteit:** midden (bespaart reserve, maakt
P1/P2 goedkoper haalbaar).

---

## P4 — Mid-run gate draait maar één keer (ronde 2)

**Probleem.** `if (round === 2 && ...)` (`swarm.mjs:1667`). Claims uit ronde 3+ worden pas bij de
final pass gezien. Een agent die in latere rondes fabriceert, wordt niet vroeg getermineerd
(`state.penalizedRoles`) en blijft exploration-budget opmaken tot het einde. De vroege-terminatie,
het hele punt van de mid-run pass, dekt nu alleen ronde ≤2.

**Voorstel — cadans i.p.v. eenmalig.** Draai een mid-run-achtige audit telkens als er sinds de
vorige gate-pass ≥ K nieuwe onbeoordeelde findings zijn bijgekomen (bv. K=5), of elke N rondes,
betaald uit de mid-run-deel van de reserve. Budgetbegrenzing blijft `OVERSEER_MID_RUN_SHARE` als
plafond over álle mid-run passes samen (niet per pass), zodat de final pass zijn deel houdt.

```js
// in de rondelus, na de worker-pool:
const newUnaudited = countUnaudited(dir); // findings zonder overseer.verdict
if (overseerRole && newUnaudited >= MIDRUN_TRIGGER && midRunBudgetLeft() > 0) {
  await runOverseerPass('mid-run');
}
```

**Risico:** gate-budget eerder op → final pass krapper. Mitigatie: hard plafond op de som van
mid-run-spend (reserve × `OVERSEER_MID_RUN_SHARE`), expliciet apart van de final-reserve.
**Wat meeverandert:** rondelus in `startSwarm`, een teller voor onbeoordeelde findings,
`docs/OVERSEER.md` "Schedule". `overseer-selftest.mjs` raakt dit niet direct (die test enforcement,
niet scheduling). **Inspanning:** M. **Prioriteit:** midden.

---

## P5 — Eén sequentiële gate: latency-staart en contextlimiet

**Probleem.** De gate is één agent die het hele bord in één context beoordeelt (`runOverseerPass`
→ één `runAgent`). Voor grote runs is dit (a) de seriële staart aan het einde van de run, en (b) een
lange-context-betrouwbaarheidsrisico — de reden dat `verdict.mjs` verdicts regel-voor-regel naar
een bestand schrijft i.p.v. één JSON-blok, en dat `repairJsonText` bestaat.

**Voorstel — gate-segmentatie (zorgvuldig).** Splits de reproduceer-fase over 2–3 gate-agents die
concurrent draaien, elk een severity-bucket of surface-cluster, gevolgd door één lichte
consolidatie-agent die alleen cross-finding DUPLICATE-detectie doet. De verdicts blijven via
`verdict.mjs` naar één bestand schrijven (dat is al deduplicerend per findingId), dus de merge is
triviaal.

**Waarom dit het laatste is wat je aanraakt:** je verliest de "één rechter, één consistente norm"
en de natuurlijke cross-finding-dedup. Mitigatie: de dedup zit al grotendeels in `mergeReport`
(near-duplicate folding), dus de consolidatie-agent hoeft alleen de restgevallen te doen.

**Alternatief, veel goedkoper (aanbevolen eerst):** raak de architectuur niet aan, maar versterk de
prompt zodat de gate ná elke batch `verdict.mjs --batch` flusht (al ondersteund) — dan houdt een
voortijdig gekilde gate zijn reeds geschreven verdicts (`readVerdictLines` leest het bestand). Dit
vangt het grootste deel van het betrouwbaarheidsrisico zonder parallellisme.

**Wat meeverandert:** `runOverseerPass` (van 1 naar N child-agents + consolidatie), of alleen
`overseerPrompt`-instructie. `docs/OVERSEER.md` "How a gate pass works". **Risico:** hoog bij echte
segmentatie (consistentie). **Inspanning:** prompt-variant S, segmentatie L. **Prioriteit:** laag;
doe de prompt-variant nu, segmentatie alleen als P1/P2 de latency/omvang niet al oplossen.

---

## INFRA-CLUSTER (P6–P9)

## P6 — Engine-default is `agent`, niet `swarm` (robuustheid)

**Probleem.** `worker/worker.mjs:88`: `const SCAN_ENGINE = (process.env.HMW_SCAN_ENGINE || "agent")...`.
De productiebelofte "swarm is altijd" (geheugen: *scan-engine-always-swarm*) hangt volledig aan de
env-var in `/etc/hmw/worker.env`. Ontbreekt die ooit (nieuwe host, vergeten regel, typo), dan draait
productie **stil** de enkele agent (`runner.mjs`) — een heel ander, zwakker product zonder Overseer,
zonder dat iets alarmeert. `scripts/start-worker.ps1:23` heeft dezelfde `|| 'agent'`-default.

**Voorstel.** Maak `swarm` de default, óf faal luid als de engine in productie niet expliciet is
gezet. Veiligste combinatie:
```js
// default naar swarm (swarm is het product):
const SCAN_ENGINE = (process.env.HMW_SCAN_ENGINE || "swarm").trim().toLowerCase() === "agent" ? "agent" : "swarm";
```
en bij het laden luid loggen welke engine actief is (gebeurt al: `:726` "scan engine loaded").
Overweeg een harde weigering als `NODE_ENV`/een productievlag gezet is én de engine `agent` is
zonder expliciete opt-in.

**Wat meeverandert:** `worker/worker.mjs:88`, `scripts/start-worker.ps1:23`, commentaarblok
`:8-13`, `docs/TODO.md`/`docs/LINUX-WORKER.md` waar `HMW_SCAN_ENGINE=agent` als voorbeeld staat.
`deploy/worker.env.example` zet al `swarm`, dus die blijft. **Risico:** zeer laag — dev kan nog
expliciet `agent` kiezen. **Inspanning:** S. **Prioriteit:** hoog (goedkoopste robuustheidswinst).

---

## P7 — Synchrone volle-bestand-I/O op het hete pad

**Probleem.** `save(dir, state)` herschrijft de hele `scan.json` (JSON.stringify van de groeiende
`state`, inclusief `state.agents`) bij **elke** gemeten stap, voor elke lane
(`swarm.mjs:1021` in de `step_end`-handler). Met tot 10 concurrente lanes die elk vele stappen
emitten, is dat veel synchrone `writeFileSync` op één event-loop. Daarnaast herlezen `laneGaps`,
`ingestRoutes`, `recordNovelty` en `teamYield` telkens het volledige `coverage.jsonl` (volledige
parse). De adapter throttlet findings-reads al op 2s (`scan-adapter.mjs:517`), maar de swarm zelf
throttlet zijn eigen saves niet.

**Voorstel.**
1. **Throttle `save`** tot bv. max 1×/sec met een trailing flush, en forceer een directe save bij
   toestandsovergangen (agent start/eind, overseer-pass, done). De bus levert `state` by-reference,
   dus de adapter ziet verse waarden ook zonder schijfwrite; alleen de statusWatcher (elke 5s) en
   een crash hebben de schijf nodig — een trailing flush dekt beide.
2. **Cache de coverage-parse** op `mtime`: `readCoverage` houdt de geparste rijen vast tot het
   bestand wijzigt. Scheelt N volle parses per ronde.

```js
let saveTimer = null, saveDirty = false;
function save(dir, state, { now = false } = {}) {
  if (now) { writeState(dir, state); saveDirty = false; return; }
  saveDirty = true;
  if (!saveTimer) saveTimer = setTimeout(() => { if (saveDirty) writeState(dir, state); saveTimer = null; }, 1000);
}
```

**Risico:** een crash tussen twee flushes verliest ≤1s state — acceptabel (findings.json en
coverage.jsonl zijn de bron van waarheid, niet scan.json). **Wat meeverandert:** `save`-helper in
`swarm.mjs` (en evt. `runner.mjs`), `readCoverage`-cache. **Inspanning:** M. **Prioriteit:** midden
(schaalt mee met grote Deep-runs; op kleine runs onmerkbaar).

---

## P8 — Doc/code-drift in capaciteit

**Probleem.** Code: `capacityFor` geeft `agentCap = min(256, max(16, ceil(budgetUsd * 3)))`
(`swarm.mjs:84,119`, comment "Three attempts per dollar"). Docs lopen achter:
`INSTRUCTIONS.md §7.6` en `docs/OVERSEER.md` zeggen nog `budget * 2`, max **64**, met voorbeeld
"$20 → 40 attempts" — code geeft 60, en `overseer-selftest.mjs:469-472` bevestigt juist de nieuwere
getallen (`agentCap(20) >= 40`, `agentCap(500) === 256`). De drift is dus docs-only.

**Voorstel.** Lijn de docs op de code (256 / ×3) en corrigeer het rekenvoorbeeld ($20 → 60). Bevestig
tegelijk of 256 de bedoelde harde cap is (de selftest pint 256; dus ja). Niet inhoudelijk riskant,
puur consistentie zodat capaciteitsplanning klopt.

**Wat meeverandert:** `INSTRUCTIONS.md §7.6`, `docs/OVERSEER.md` "Budget reserve and schedule".
**Inspanning:** S. **Prioriteit:** laag (hygiëne), maar doe het zodra je toch aan de budget-docs zit
(P1/P2).

---

## P9 — Rival-team staat default uit

**Probleem/kans.** `docs/overseer-competition.md` concludeert — met redenering die klopt — dat een
rival-team als **extra verkenner** (niet als rivaliserende rechter) de recall verhoogt zónder de
proof-bar te raken: het schrijft findings naar dezelfde `findings.json`, en de ene Overseer oordeelt
alles met dezelfde norm. De code implementeert dit al volledig, inclusief een `auto`-modus die de
rival twee rondes laat bewijzen en daarna promoot of dropt (`swarm.mjs:1676-1701`,
`AUTO_RIVAL_*`-constantes, gekalibreerd op Quick-scan-benchmarks). Maar de default is `off`
(`swarm.mjs:1503` `HMW_RIVAL_TEAM` unset → off).

**Voorstel.** Dit is een product/kosten-beslissing, geen techniek: de code is er. Stappen:
1. Draai de A/B uit `overseer-competition.md §8` (precisie, recall, proof-density, kosten per bewezen
   finding) op een paar echte targets met `HMW_RIVAL_TEAM=auto`.
2. Houdt precisie stand en stijgt recall, zet `auto` default aan (via `deploy/worker.env` of de
   code-default), met de budget-share (`AUTO_RIVAL_PROBE_SHARE = 0.12`) als veiligheidsrem.

**Wat meeverandert:** alleen config (`deploy/worker.env.example:56` heeft de regel al als comment),
of de default in `swarm.mjs:1503`. **Risico:** budget-verdunning van de primaire lanes; de
auto-promote/drop dekt dat af. **Inspanning:** S (config) + meetwerk. **Prioriteit:** laag-midden;
meet eerst.

---

## 2. Prioritering en roadmap

Volgorde zo gekozen dat afhankelijkheden kloppen (P3 maakt reserve vrij die P1/P2 nodig hebben; P2
beschermt recall zodra de gate krapper draait).

**Fase A — hoge waarde, laag risico (eerst):**
- **P6** engine-default → `swarm` + luid falen (S, robuustheid)
- **P2** geen stille recall-verlies: severity-sortering + high/crit behouden als SUSPECTED (M)
- **P5-prompt** per-batch flush van verdicts (S, betrouwbaarheid)

**Fase B — kwaliteit van de gate (kern van de vraag):**
- **P3** carry-forward mid-run-verdicts (M, bespaart reserve)
- **P1a** hybride Ultra-gate voor high/crit op alle runs (M, + kosten-check)
- **P4** mid-run cadans i.p.v. eenmalig (M)

**Fase C — schaal & hygiëne:**
- **P7** save-throttle + coverage-cache (M)
- **P8** docs op code lijnen (S)
- **P9** rival `auto` meten en evt. aanzetten (S + meetwerk)

**Bewust uitgesteld:** P1b (volledige Ultra-gate; prijsbesluit), P5-segmentatie (consistentierisico).

---

## 3. Meetplan (hoe weten we of het werkt)

Uit `overseer-competition.md §8`, toegepast op elke gate-wijziging (P1–P4). A/B op hetzelfde target
en budget, oud vs nieuw:

- **precisie** — aandeel behouden claims dat een blinde her-check overleeft (mag niet dalen; dit is
  het product)
- **recall** — aandeel van een bekende-issue-set dat we behouden (P2/P3/P4 moeten dit laten stijgen)
- **proof-density** — reproducties per behouden claim (mag niet dalen → alarm voor "accepteren i.p.v.
  bewijzen")
- **kosten per bewezen finding** (mag dalen of gelijk blijven)
- **gate-tijd per claim** (een daling hier is juist een alarm bij P5-segmentatie)
- **budget-split** exploration vs gate, gepland vs werkelijk

Faal-criterium: zodra precisie daalt, is de wijziging fout — ongeacht wat recall doet.

---

## 4. Samenvatting

- Grootste kwaliteitswinst: **P1a** (sterker model op de high/crit-reproducties) + **P2** (geen
  stille recall-verlies), samen te doen.
- Goedkoopste robuustheidswinst: **P6** (engine-default).
- P3/P4 maken de gate efficiënter zodat P1/P2 binnen budget passen.
- P5-segmentatie en P1b alleen als de goedkopere stappen de omvang/latency/kosten niet oplossen.
- Alles blijft binnen de twee garanties: precisie (proof-law onaangetast) en fail-closed levering
  (de deterministische `verify_claims.mjs`-gate blijft de backstop).
