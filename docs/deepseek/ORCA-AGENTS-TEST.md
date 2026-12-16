# OrcaRouter + agents testen op de nieuwe server

Dit is de korte, praktische route om de **scan-agents** op de LeaseWeb-server te testen met **OrcaRouter**. Het test de zwerm zelf; het is nog niet de SaaS-worker (die draait nog een stand-in, zie S1 in [`SIMULATION-OPEN-DECISIONS.md`](../SIMULATION-OPEN-DECISIONS.md)).

## Wat je nodig hebt

- SSH-toegang tot de server (Ubuntu 24.04).
- Een **OrcaRouter API-key** (`ORCAROUTER_API_KEY`).
- Een **DeepSeek API-key** (`DEEPSEEK_API_KEY`) - alleen nodig voor de rapportschrijver later, niet voor deze agent-test.
- Een **testdomein dat je bezit of waarvoor je schriftelijke toestemming hebt**. Gebruik niet LeaseWeb, andere klanten of andermans sites.

## 1. Server klaarzetten (eenmalig, ±10 min)

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y git curl unzip
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs
node -v    # moet v24.x of nieuwer zijn
```

Installeer de DSH CLI:

```bash
sudo npm install -g @deepseek-ai/dsh@0.2.2-rc.1
dsh --version
```

Als die versie niet bestaat: `sudo npm install -g @deepseek-ai/dsh@latest`.

Chrome en (optioneel) nuclei:

```bash
sudo apt install -y chromium
# optioneel, voor de volledige scan:
sudo apt install -y golang-go
go install github.com/projectdiscovery/nuclei/v3/cmd/nuclei@latest
echo 'export PATH=$PATH:$(go env GOPATH)/bin' >> ~/.bashrc
source ~/.bashrc
nuclei -version
```

## 2. Repo ophalen

```bash
sudo mkdir -p /opt/hackmywebsite && sudo chown $USER:$USER /opt/hackmywebsite
git clone https://github.com/maxnieuwenhuijs/hackmywebsite.git /opt/hackmywebsite
cd /opt/hackmywebsite
git pull
```

De repo bevat nu de kleine runtime-wijziging die `ORCAROUTER_API_KEY` doorgeeft op Linux (`dsh-runtime.mjs`). Controleer:

```bash
grep -n ORCAROUTER_API_KEY dsh-runtime.mjs
```

## 3. OrcaRouter als standaardmodel instellen

**Verplicht: je moet hier je eigen OrcaRouter-key invullen.** `jouw-orca-key` is een placeholder, geen echte waarde. Zonder key starten de agents niet (auth-fout) en zie je geen requests in het OrcaRouter-dashboard. De key is geheim: niet in Git, niet in chat, niet in een screenshot.

### 3a. Waar haal je de key?

- Je hebt hem waarschijnlijk al op deze Windows-machine: open `C:\Users\maxni\.dsh\.credentials.yaml` in Notepad en kopieer de waarde achter `ORCAROUTER_API_KEY:`. De regel eronder is `DEEPSEEK_API_KEY:`.
- Of log in op het OrcaRouter-dashboard en maak/kopieer daar een API-key.

### 3b. Key op de server zetten

Kies één route.

**Route A - credentials-bestand (werkt voor de worker en de smoke-test):**

```bash
mkdir -p ~/.dsh
nano ~/.dsh/.credentials.yaml
```

Plak met je eigen waarden:

```yaml
ORCAROUTER_API_KEY: "plak-hier-je-orca-key"
DEEPSEEK_API_KEY: "plak-hier-je-deepseek-key"   # alleen nodig voor rapport later
```

```bash
chmod 600 ~/.dsh/.credentials.yaml
```

`dsh-runtime.mjs` leest dit bestand en geeft de key door aan DSH.

**Route B - via je shell (makkelijk voor handmatige tests):**

```bash
nano ~/.bashrc
# voeg toe:
export ORCAROUTER_API_KEY="plak-hier-je-orca-key"
export DEEPSEEK_API_KEY="plak-hier-je-deepseek-key"   # alleen nodig voor rapport later
source ~/.bashrc
```

Controleren zonder de key te printen:

```bash
test -n "$ORCAROUTER_API_KEY" && echo "ORCA-key staat klaar" || echo "ORCA-key ONTBREEKT"
test -n "$DEEPSEEK_API_KEY" && echo "DeepSeek-key staat klaar" || echo "DeepSeek-key ontbreekt (mag voor deze test)"
```

Bij Route A moet je voor een losse handmatige `dsh`-run de variabele alsnog exporteren; de smoke-test via `dsh-runtime.mjs` leest het bestand wel.

Kopieer daarna het OrcaRouter-profiel:

```bash
mkdir -p ~/.dsh/profiles/headless
cp /opt/hackmywebsite/docs/deepseek/headless-orca.cordis.patch.yml \
   ~/.dsh/profiles/headless/cordis.patch.yml
```

Optioneel, alleen voor de leesbaarheid van de smoke-output:

```bash
export DSH_LLM_PROVIDER=orca
```

Het profiel zet het standaardmodel op **`orca/orcacyber-flash-1214`**. Daarmee is een succesvolle run het bewijs dat de OrcaRouter-route werkt: de DeepSeek-API kent dit model niet.

Wil je in plaats daarvan **Ultra** testen: kopieer het profiel, vervang de laatste regel `model: orca/orcacyber-flash-1214` door `model: orca/orcacyber-ultra-1.0` en verwijder de regel `reasoningEffort: high` (Ultra ondersteunt die niet; DSH weigert de run anders). De benchmark van 2026-12-09 liet zien dat Ultra in deze pipeline nog geen afgeronde rapporten oplevert; Flash blijft voorlopig de standaard. Zie [`../ORCA-BENCHMARK-2026-12-09.md`](../ORCA-BENCHMARK-2026-12-09.md).

## 4. Smoke-test: praten de agents via Orca?

```bash
cd /opt/hackmywebsite
node scripts/linux-dsh-smoke.mjs
```

Verwacht: een `final`-antwoord en geen foutmelding. De `provider`-regel kan `deepseek` zeggen als je `DSH_LLM_PROVIDER` niet hebt gezet; dat is alleen een label. Controleer in het **OrcaRouter-dashboard** dat er een request bij staat. Geen Orca-request = verkeerde key of profiel.

## 5. De agents echt laten draaien

### Optie A - via de scanportal (makkelijkst)

Start de lokale scanportal op de server:

```bash
cd /opt/hackmywebsite
PORT=7777 node server.mjs
```

Open vanaf je laptop een SSH-tunnel:

```bash
ssh -L 7777:127.0.0.1:7777 hmw@JOUW_SERVER_IP
```

Ga naar `http://127.0.0.1:7777`, maak een scan voor je testdomein, kies een budget (begin met **$2** voor een core-run; **$20** voor een volledige run) en start hem.

Let op: de oude scanportal kan op Linux nog geen PDF/DOCX maken (hardcoded Windows-paden voor Python/LibreOffice). Voor het testen van de agents is dat niet erg; het scanresultaat en de swarm-log staan wel in `scans/<id>/`.

### Optie B - direct, zonder portal

Maak een testscript:

```bash
cat > /opt/hackmywebsite/_orca-test.mjs <<'EOF'
import { startSwarm } from './swarm.mjs';
const url = process.argv[2];
const budgetUsd = Number(process.argv[3] || 2);
if (!url) { console.error('usage: node _orca-test.mjs <https-url> [budget-usd]'); process.exit(2); }
const id = 'orca-test-' + new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
console.log('scan:', id);
await startSwarm({ id, url, budgetUsd, mode: 'swarm', aggressive: false });
console.log('klaar:', id);
process.exit(0);
EOF
node _orca-test.mjs https://jouw-testdomein.tld 2
```

De resultaten staan in `scans/<id>/`:

```bash
ls scans/<id>/
tail -f scans/<id>/board.jsonl
ls scans/<id>/agents/
```

## 6. Controleren of het echt werkt

- **OrcaRouter-dashboard:** requests/usage lopen op tijdens de scan.
- **Geen auth-fout** in de scan-log; een verkeerd model of key geeft meteen een fout.
- **Agents:** `scans/<id>/agents/` bevat per agent een log; `board.jsonl` groeit; de Overseer schrijft `overseer.json`.
- **Budget:** de cost-meter gebruikt nog de DeepSeek-prijstabel; bij Orca kan het bedrag afwijken. Voor een test is dat acceptabel; voor productie later een Orca-prijsbestand maken.

## 7. Wat je hiermee nog niet test

- De **SaaS-worker** (`worker/worker.mjs`) draait nog de mock; die voert geen echte scan uit. Registreer hem nu niet als productie-worker.
- De **rapportpijplijn** op Linux (PDF/DOCX, Python/LibreOffice) is nog niet klaar; deze test gaat over de agents en de Orca-route.
- **Egress/rDNS/abuse**: dit is een test vanaf het server-IP. Zorg dat je alleen je eigen testdomein scant en houd het aantal requests laag.

## 8. Later: SaaS-worker aansluiten

Pas als de echte scan-adapter (S1) klaar is:

1. Op de portal `/admin/egress`: bron-IP/range van de server toevoegen.
2. Op `/admin/workers`: worker registreren, token kopieren.
3. Op de server: `HMW_WEB_URL=https://<portal>`, `HMW_WORKER_TOKEN=...`, `HMW_RUNS_DIR=/opt/hmw/runs`, `HMW_SCANNER_USER_AGENT=...`, daarna `node worker/worker.mjs` als systemd-service.
4. Eerste run alleen tegen een gecontroleerd testdomein; daarna de twee-gate rapportcontrole en de abuse-procedure.

## Veiligheid, in één alinea

Scan alleen een domein dat je bezit of waarvoor je toestemming hebt. Geen LeaseWeb-infrastructuur, geen andere klanten, geen shared hosting, geen DoS/volumetest. Houd één test tegelijk en een laag budget; stop de run als de target of de provider klaagt. Zie [`ABUSE-RESPONSE.md`](../ABUSE-RESPONSE.md).
