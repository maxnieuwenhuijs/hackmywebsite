# Livegang portal: draaiboek (versie Claude, 2026-12-06)

Dit is de afvinklijst voor de eerste deploy van de portal (web, API, admin, database en Caddy) op een Ubuntu-droplet. De uitleg per onderdeel staat in [`README.md`](README.md) in deze map; hier staat de volgorde, plus wat sinds die README is veranderd. De scanworker valt buiten deze deploy (zie `docs/LINUX-SERVER-TODO.md`).

Volgorde: eerst alles klaarzetten (A), dan deployen (B), dan controleren (C). Pas na C mag er echte klantverkeer of scanverkeer komen.

---

## A. Vooraf klaarzetten (zonder server)

### A1. Accounts en sleutels die alleen jij kunt regelen

- [ ] **Domein en DNS:** A-record van het portaladres (bv. `app.hackmywebsite.ai` of `hackmywebsite.ai`) naar het IP van de droplet. Bij Cloudflare-proxy: eerst op "DNS only" zetten tot Caddy een certificaat heeft, en daarna `TRUSTED_PROXY_HOPS=2` (zie README).
- [ ] **Resend:** verzenddomein geverifieerd (SPF, DKIM), API-sleutel aangemaakt, webhook naar `https://<domein>/api/webhooks/resend` met `email.bounced`, `email.complained`, `email.failed`. Zonder Resend kan niemand inloggen, ook staff niet.
- [ ] **Stripe:** eerst testsleutels. Stripe Tax aan (vestigingsadres NL, btw-registratie, standaard-taxcode), factuurgegevens en nummering ingesteld. Webhook naar `https://<domein>/api/webhooks/stripe` met de 12 events uit de README. Zonder Stripe Tax faalt elke checkout.
- [ ] **Mailboxen die gelezen worden:** `SUPPORT_EMAIL` en `ABUSE_EMAIL` (abuse@...). De abuse-mailbox moet bestaan vóór er scanverkeer is.
- [ ] **Authenticator-app** klaar op je telefoon voor de eerste staff-login (tweede factor is verplicht).

### A2. Geheimen genereren

Op je eigen machine, één per waarde (minimaal 16 tekens, liever 48):

```bash
openssl rand -base64 48
```

Nodig voor: `AUTH_SECRET`, `CRON_SECRET`, `DELIVERY_CODE_PEPPER`, `WORKER_TOKEN_PEPPER`, `MARIADB_ROOT_PASSWORD`, `MARIADB_PASSWORD`. Bewaar ze in je wachtwoordmanager. Later wijzigen heeft gevolgen: een nieuw `AUTH_SECRET` maakt alle tweede factoren onleesbaar, een nieuw `DELIVERY_CODE_PEPPER` beëindigt alle openstaande rapportlinks, een nieuw `WORKER_TOKEN_PEPPER` alle workertokens.

### A3. Code

- [ ] De code staat op `main` op GitHub (commit van 2026-12-06 of later).
- [ ] Let op: de repo is **openbaar**. Zet nooit `.env.production` of een andere sleutel in git. `deploy/.gitignore` sluit `.env.production` uit; controleer dat met `git check-ignore deploy/.env.production`.

---

## B. Deploy

### B1. Droplet

- Ubuntu 24.04 LTS, minimaal 2 vCPU / 4 GB RAM / 80 GB SSD. **Advies: 4 GB of meer**, want `next build` in Docker is het zwaarste moment; zet bij 4 GB ook 2 GB swap aan.
- Firewall (DigitalOcean Cloud Firewall of ufw): 22 alleen vanaf jouw IP, 80 en 443 open.
- Docker Engine plus de Compose-plugin.

```bash
# als root, eenmalig
adduser hmw && usermod -aG sudo,docker hmw
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
ufw allow from <JOUW_IP> to any port 22 proto tcp && ufw allow 80 && ufw allow 443 && ufw enable
```

SSH: wachtwoord-login uit, root-login uit (`/etc/ssh/sshd_config`), daarna `systemctl restart ssh`.

### B2. Code en instellingen

```bash
git clone https://github.com/maxnieuwenhuijs/hackmywebsite.git
cd hackmywebsite/deploy
cp .env.production.example .env.production
chmod 600 .env.production
nano .env.production
```

Invullen, met in elk geval:

| Variabele | Waarde |
|---|---|
| `DOMAIN` | het portaladres zonder https |
| `AUTH_URL`, `NEXT_PUBLIC_APP_URL` | `https://<DOMAIN>` (zelfde adres) |
| geheimen uit A2 | `AUTH_SECRET`, `CRON_SECRET`, `DELIVERY_CODE_PEPPER`, `WORKER_TOKEN_PEPPER`, MariaDB-wachtwoorden |
| `DATABASE_URL` | moet hetzelfde wachtwoord en dezelfde gebruiker bevatten als `MARIADB_USER`/`MARIADB_PASSWORD` |
| `ADMIN_EMAILS` | jouw eigen adres (eerste admin) |
| `OPS_EMAILS`, `SUPPORT_EMAILS` | leeg laten of collega's |
| Resend | `RESEND_API_KEY`, `EMAIL_FROM`, `SUPPORT_EMAIL`, `RESEND_WEBHOOK_SECRET` |
| Stripe | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (eerst test, `sk_test_...`) |
| Abuse | `ABUSE_EMAIL`, `ABUSE_PHONE` (optioneel), `ABUSE_OFFICER_NAME` |
| `TRUSTED_PROXY_HOPS` | `1` (alleen Caddy), `2` met Cloudflare-proxy ervoor |
| Alle `ALLOW_DEV_*`, `DEMO_MODE`, `RATE_LIMIT_DISABLED` | `0` |

### B3. Opstarten

```bash
docker compose --env-file .env.production up -d --build
docker compose --env-file .env.production ps
docker compose --env-file .env.production logs -f migrate web
```

- De `migrate`-service draait `prisma migrate deploy` (16 migraties, laatste `20261204170000_user_locale`) vóór de webcontainer start.
- De eerste build duurt enkele minuten. Dit is de **eerste volledige productiebuild** van deze versie: lokaal draait alleen `next dev`. Faalt de build, kijk dan in `docker compose logs web` (of de build-output) naar de eerste TypeScript- of importfout.
- Caddy haalt automatisch een certificaat zodra DNS naar de droplet wijst.

### B4. Back-ups

```bash
chmod +x backup-db.sh
crontab -e   # bv. elke nacht om 03:00
0 3 * * * cd /home/hmw/hackmywebsite/deploy && ./backup-db.sh >> backup.log 2>&1
```

Vergeet de twee volumes niet: `report-data` (verzegelde rapporten) en `authorization-data` (geüploade machtigingen). Zet die bij de back-up of op Spaces (`SPACES_*`). Doe vóór livegang één keer een terugzet-oefening.

---

## C. Controleren na de deploy

Gezondheid:

```bash
curl -fsS https://<DOMAIN>/api/health
```

Afvinken in de browser:

- [ ] Homepage laadt, de scrollfilm speelt (frames uit `public/scroll/journey`, 38 MB, zitten in de image).
- [ ] **Talen:** taalkiezer rechtsboven toont 31 talen. Een browser op Duits krijgt Duits zonder te kiezen; een keuze in de kiezer wint daarna (cookie `hmw-locale`). Arabisch staat rechts-naar-links.
- [ ] **Eerste admin:** inloggen op `/login` met het adres uit `ADMIN_EMAILS`, magic link komt binnen via Resend, tweede factor instellen, de tien herstelcodes **offline** bewaren.
- [ ] `/admin/email`: "Send me a test mail" komt aan.
- [ ] **Stripe-test:** opwaarderen met `4242 4242 4242 4242`: saldo op `/wallet`, betaling op `/admin/payments`, factuur geregistreerd. Daarna één test kopen zonder saldo: checkout vraagt precies de pakketprijs (Quick scan €249, Pentest €990, Deep €2.490, excl. btw).
- [ ] Een tweede account (ander e-mailadres, browser op Nederlands): inloggen bewaart Nederlands op het account, en mails en meldingen komen daarna in het Nederlands.
- [ ] `/abuse` en `/.well-known/security.txt` tonen het juiste abuse-adres.
- [ ] Opstartlog bevat geen melding over genegeerde dev-switches (`docker compose logs web | grep -i dev`).

Pas daarna:

- [ ] Stripe naar live-sleutels (`sk_live_...`, nieuwe webhook-secret voor de live endpoint), `docker compose --env-file .env.production up -d`.
- [ ] Accountant bevestigt de btw-behandeling, één echte factuur en creditnota gecontroleerd.

---

## D. Bekend open vóór echte klanten

Dit blokkeert de deploy niet, maar wel het verkopen of publiek aanzetten:

1. **Reviews op de homepage zijn voorbeelden.** `src/components/review-marquee.tsx` (`PLACEHOLDER_REVIEWS`, sites op `.example`). Verzonnen reviews tonen mag niet: vervang ze door echte, goedgekeurde quotes of haal de sectie weg vóór je de site publiek maakt.
2. **Geen worker = geen scans.** Runs blijven in de wachtrij tot een worker is geregistreerd op `/admin/workers` met een bronbereik dat actief is op `/admin/egress`. Zie `docs/LINUX-SERVER-TODO.md`.
3. **Geldregel schoon resultaat:** een andere sessie wijzigde de regel voor het tegoed na een schoon resultaat. Bij de laatste volledige testrun faalden daar nog 7 API-tests en 2 browsertests (factuur, admin-journey stap 5, customer-journey 12a). Alle andere tests slaagden (unit 445/445, API 532, e2e 84). Controleer dit vóór de eerste betaalde klant.
4. **Nog Engels in andere talen:** de staff-console en staff-mails, de juridische toestemmingsteksten, en de tekst onder een paar meldingen die uit meerdere zinnen bestaat (de titel is wel vertaald).
5. **Open besluit:** eigendomsbewijzen en run-machtigingen blijven na het verwijderen van een account 2 jaar bewaard (zo gebouwd). Bevestigen of aanpassen.

---

## E. Updates na de eerste deploy

```bash
cd ~/hackmywebsite && git pull
cd deploy && docker compose --env-file .env.production up -d --build
docker compose --env-file .env.production logs --tail=100 migrate web
```

Nieuwe migraties draaien automatisch via `migrate`. Noodherstel van een staff-tweede factor: zie "Break-glass" in [`README.md`](README.md).
