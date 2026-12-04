# Note Agent (PWA iPhone + API + tray PC)

Design only — 4 dicembre 2026, Europe/Rome. Nessun codice, nessun deploy, nessun account creato in questa fase.

Obiettivo: Luca scrive una nota sull'iPhone, la «manda» all'agente con un gesto di trascinamento (ispirato al video [pull to agent](https://x.com/BenLouisX/status/2128240442198413585) di @BenLouisX, 6 s), Grok Bot risponde, e la stessa conversazione compare in tempo reale sul widget/tray Windows. Il backend espone **API REST proprie e documentate**, così in futuro altri servizi parlano con lo stesso contratto, senza legarsi al client Supabase.

Repo prevista: `Lvc-IOS/note-agent` (privata). Codice, quando Luca approva, scritto da DeepSeek via `/workspace/tools/deepseek-code/ds-code.sh`, mai su `main`, nessun deploy senza OK esplicito. Cartella di lavoro: `/workspace/pwa-note-agent`.

Riferimenti interni:

- Tray esistente (DLS-4): `/workspace/dev-notes/grokbot-tray.md`, codice `/workspace/grokbot-tray`, repo `Lvc-IOS/grokbot-tray`. Electron Windows 11, popup WebView su X Chat, badge `usage.json`. **Non ancora installata** (si attende «installa»). La routine che scriveva `usage.json` è stata messa in pausa / richiesta di cancellazione: questo progetto **non** dipende da quella routine.
- Pattern infrastruttura già usati da Luca: Cloudflare Workers + D1 (guardaroba), Workers su custom domain (iossreviews, aimvicta).

---

## 1. Architettura

Un Worker unico serve la PWA (asset statici) e l'API (`/api/v1/*`). Il database D1 è l'unica fonte di verità. Un Durable Object per account (`NoteHub`) fa da fan-out realtime (SSE, in seguito WebSocket). I client (PWA, tray, servizi terzi) usano solo HTTP + SSE: nessuno parla con D1 o con il DO direttamente.

```mermaid
flowchart LR
  subgraph clients [Client]
    PWA[PWA iPhone]
    Tray[Tray Windows<br/>grokbot-tray]
    Svc[Servizi futuri]
  end

  subgraph cf [Cloudflare Worker]
    API[Hono API /api/v1]
    Assets[Asset PWA]
    Hub[Durable Object NoteHub<br/>SSE / fan-out]
  end

  D1[(D1 note_agent)]
  Agent[Grok Bot<br/>routine webhook]

  PWA -->|HTTPS REST + SSE| API
  Tray -->|HTTPS REST + SSE| API
  Svc -->|API key + REST| API
  API --> D1
  API -->|broadcast eventi| Hub
  Hub -->|text/event-stream| PWA
  Hub -->|text/event-stream| Tray
  API -->|"POST HMAC outbound"| Agent
  Agent -->|"POST /webhooks/agent<br/>service key"| API
```

Flusso di invio (gesto pull → risposta):

```mermaid
sequenceDiagram
  actor Luca
  participant PWA
  participant API
  participant D1
  participant Hub as NoteHub SSE
  participant Tray
  participant GB as Grok Bot routine

  Luca->>PWA: scrive la nota (autosave draft)
  PWA->>API: PUT /notes/{id} (debounce)
  API->>D1: upsert draft
  Luca->>PWA: pull oltre soglia
  PWA->>API: POST /notes/{id}/send
  API->>D1: messaggio user + status queued
  API->>Hub: note.updated, message.created
  Hub-->>PWA: SSE
  Hub-->>Tray: SSE
  API->>GB: POST webhook HMAC (note.sent)
  GB-->>API: 2xx
  API->>D1: status processing
  API->>Hub: note.updated
  Note over GB: la routine elabora la nota
  GB->>API: POST /webhooks/agent (risposta)
  API->>D1: messaggio agent + status done
  API->>Hub: message.created, note.updated
  Hub-->>PWA: SSE (risposta)
  Hub-->>Tray: SSE + toast nativo Windows
```

Separazione delle responsabilità:

| Pezzo | Ruolo | Non fa |
|---|---|---|
| PWA | Comporre, gesto pull, lista, conversazione, installazione Home Screen | Scrivere sul DB, chiamare Grok Bot in diretto |
| Tray | Stesso contratto API; toast Windows quando arriva una risposta | Sostituire X Chat; dipende da `usage.json` |
| API Hono | Contratto stabile, auth, validazione, persistenza, firma webhook | Esporre D1 o Supabase ai client |
| D1 | Source of truth (note, messaggi, chiavi, consegne) | Realtime |
| NoteHub (DO) | Fan-out eventi a chi è in primo piano | Persistenza di business |
| Routine Grok Bot | Elaborare la nota e richiamare l'API per scrivere la risposta | Conoscere D1 o la PWA |

---

## 2. Stack (scelta e motivazione)

**Scelta: Cloudflare Workers + Hono + D1 + un Durable Object SQLite per l'SSE. PWA in Vite + React + TypeScript (strict), manifest e service worker (`vite-plugin-pwa`).**

Perché, e perché è economico:

- Luca ha già account Cloudflare e lo stesso schema (Worker + D1) su guardaroba; iossreviews e aimvicta sono già su Workers. Niente nuovo fornitore, niente carta da aggiungere in fase 1.
- **API-first:** Hono pubblica il contratto OpenAPI (`docs/openapi.yaml`). PWA, tray e servizi futuri sono client HTTP. Il giorno in cui si volesse cambiare DB (es. Postgres/Supabase o Neon) si cambia solo l'adapter nel Worker: i client restano identici. Questo soddisfa il vincolo «non legarsi solo al client Supabase».
- Piano **Workers Free** basta per un solo utente: 100 000 richieste/giorno sul Worker, D1 5 M letture e 100 k scritture/giorno, 5 GB / 500 MB per database. I Durable Object con backend SQLite sono disponibili anche sul Free (100 000 req/giorno, 13 000 GB-s/giorno). Con hibernation delle connessioni SSE il consumo di durata è minimo.
- Hono è piccolo, tipizzato, gira nativo sui Workers, genera facilmente OpenAPI.
- Vite + React + TS è lo stack già usato su gommistafabri e familiare a DeepSeek / Dario.
- Alternative scartate:
  - *Supabase client nella PWA:* comodo, ma i servizi futuri dipenderebbero da supabase-js e dalle chiavi anon/RLS invece che da un'API nostra. Supabase resta un'opzione *dietro* Hono, non davanti.
  - *Vercel + Neon / Supabase Edge:* altro account o altro bill, duplica ciò che Cloudflare già copre.
  - *WebSocket puro senza DO:* un Worker «normale» non è pensato per tenere aperte tante connessioni lunghe; il DO con hibernation è il modo supportato.
  - *Solo polling:* va bene come fallback (e lo terremo), ma «tempo reale» si fa meglio con SSE, e a volume di un utente sta nel Free.

Realtime:

- **Primario:** `GET /api/v1/stream` (SSE) dal Durable Object `NoteHub`. Eventi: `note.created`, `note.updated`, `message.created`, `heartbeat` (~25 s, tiene aperta la connessione).
- **Fallback:** `GET /api/v1/notes?since=<cursor>` ogni 2–3 s se EventSource cade (iOS in background, rete instabile, tray appena avviata).
- **Fase 2:** Web Push (iOS 16.4+, solo PWA sulla Home Screen) quando l'app non è in primo piano; toast nativi già in fase tray via Electron.

Hosting previsto (da confermare, vedi decisioni): un Worker `note-agent` sull'account Cloudflare già usato per guardaroba / iossreviews (`Lbozzardini`), prima su `*.workers.dev`, poi eventuale dominio custom. Assets della PWA nello stesso Worker (`run_worker_first` solo per `/api/*`), come guardaroba.

---

## 3. Modello dati

Identificatori: ULID (ordinabili, safe per URL). Timestamp in ISO-8601 UTC. Soft delete sulle note (`deleted_at`). Corpo nota max 16 KiB in MVP (abbastanza per un messaggio all'agente, rientra comodo nel limite riga D1 da 2 MB e nel payload webhook).

### 3.1 `notes`

| Campo | Tipo | Note |
|---|---|---|
| `id` | TEXT PK | ULID |
| `title` | TEXT NULL | Opzionale; se vuoto la UI usa le prime parole del body |
| `body` | TEXT NOT NULL | Testo corrente della nota (draft o snapshot inviato) |
| `status` | TEXT NOT NULL | Vedi macchina a stati |
| `source` | TEXT NOT NULL | `pwa` \| `tray` \| `api` |
| `idempotency_key` | TEXT UNIQUE NULL | Per create/send idempotenti |
| `error_code` | TEXT NULL | Es. `webhook_failed`, `agent_timeout` |
| `error_message` | TEXT NULL | Messaggio sicuro da mostrare |
| `created_at` | TEXT NOT NULL | |
| `updated_at` | TEXT NOT NULL | |
| `sent_at` | TEXT NULL | Primo invio riuscito alla routine |
| `completed_at` | TEXT NULL | Quando lo status diventa `done` |
| `deleted_at` | TEXT NULL | Soft delete |

Macchina a stati:

```
draft ──send──► queued ──webhook 2xx──► processing ──risposta agente──► done
                      │                         │
                      └── fallimento retry ─────┴──► error
draft ──delete──► (soft delete, non inviabile)
done / error ──nuovo send?──► non in MVP (si crea una nota nuova, o si valuta in fase 2 un «re-send»)
```

`queued` = scritto a DB, webhook in partenza o in retry. `processing` = la routine ha accettato il lavoro. `done` = almeno un messaggio `role=agent` è stato scritto. `error` = retry esauriti o rifiuto definitivo.

### 3.2 `messages`

| Campo | Tipo | Note |
|---|---|---|
| `id` | TEXT PK | ULID |
| `note_id` | TEXT FK | → notes.id |
| `role` | TEXT NOT NULL | `user` \| `agent` \| `system` |
| `body` | TEXT NOT NULL | |
| `client_message_id` | TEXT UNIQUE NULL | Idempotenza lato client/agente |
| `created_at` | TEXT NOT NULL | |

All'`send`, l'API copia il `body` della nota in un messaggio `role=user` (se non esiste già). Le risposte dell'agente sono `role=agent`. `system` è per errori visibili («webhook non raggiungibile»).

### 3.3 `api_keys`

| Campo | Tipo | Note |
|---|---|---|
| `id` | TEXT PK | |
| `name` | TEXT | Es. «iPhone di Luca», «tray NB-Luca», «Grok Bot» |
| `prefix` | TEXT | Primi caratteri pubblici (`nta_live_ab12…`) |
| `hash` | TEXT | SHA-256 del segreto, mai il segreto in chiaro |
| `kind` | TEXT | `user` \| `service` |
| `scopes` | TEXT | JSON array, es. `["notes:read","notes:write","messages:write"]` |
| `created_at` | TEXT | |
| `last_used_at` | TEXT NULL | |
| `revoked_at` | TEXT NULL | |

Prefissi: `nta_` token utente (PWA, tray), `nts_` service key (routine, servizi futuri). In MVP le chiavi si emettono con uno script locale / `wrangler` (un solo utente: Luca), non c'è signup. Il segreto viene mostrato una sola volta.

Scope previsti: `notes:read`, `notes:write`, `notes:send`, `messages:write`, `keys:manage` (solo utente, fase 2).

### 3.4 `webhook_deliveries`

Log delle chiamate uscenti verso Grok Bot (e, se serve, retry). Campi: `id`, `note_id`, `event_id`, `url_host` (mai query string con segreti), `status_code`, `attempt`, `next_retry_at`, `last_error`, `created_at`. Retention: 30 giorni.

### 3.5 `push_subscriptions` (fase 2)

`id`, `endpoint`, `p256dh`, `auth`, `user_agent`, `created_at`. Usato solo per Web Push; non serve all'MVP.

Cursor realtime: `updated_at` + `id` della nota/messaggio, esposto come stringa opaca `cursor` (non un offset numerico).

---

## 4. Autenticazione

Due modi, un solo header sui path pubblici: `Authorization: Bearer <token>`.

1. **Token personale (Luca)** — PWA e tray. Kind `user`. Scope completi di lettura/scrittura/send. In MVP un token per dispositivo (iPhone, PC), revocabile. Sulla PWA si incolla alla prima apertura e vive in `IndexedDB` (non in `localStorage` se evitable; comunque è un dispositivo personale). Sulla tray sta in `%APPDATA%\grokbot-tray\config.json` (`notesApiUrl`, `notesApiToken`), file già usato dall'app, ACL della cartella utente Windows.
2. **API key di servizio** — routine Grok Bot e integrazioni future. Kind `service`. Di default `messages:write` + `notes:read` (serve per rispondere e, se vuole, rileggere il thread). Non può emettere altre chiavi.

Webhook **uscente** (API → Grok Bot): firma HMAC-SHA256, stile Stripe.

- Header `X-Webhook-Signature: t=<unix>,v1=<hex>`
- Payload firmato: `{t}.{raw_body}`
- Tolleranza clock skew: 5 minuti
- Secret solo in Worker secret `AGENT_WEBHOOK_SECRET` (mai in repo, mai nei log)
- URL in Worker secret `AGENT_WEBHOOK_URL`

Webhook **entrante** (`POST /webhooks/agent`): Bearer della service key dedicata. Opzionale, stesso HMAC se la routine può firmare (difesa in profondità).

Altre regole:

- HTTPS only. CORS allowlist: origine della PWA (e `localhost` in dev). La tray è un client nativo, non usa CORS.
- Rate limit per token: 60 req/min; `POST /notes/{id}/send` 10/min. Risposta `429` + `Retry-After`.
- Header `Idempotency-Key` su `POST /notes` e `POST /notes/{id}/send`.
- Errori in `application/problem+json` (RFC 7807): `type`, `title`, `status`, `detail`, `code`.
- Nessun segreto nei log, nessuna stampa di token in chat o README.

Non in MVP: login email, magic link, Cloudflare Access, Passkey. Si possono aggiungere senza cambiare i path (si aggiunge solo come si ottiene il Bearer). Guardaroba usa Access: qui in fase 1 è eccessivo perché servono anche la tray e la routine, che non passano da un browser con Access.

---

## 5. Gesto pull-to-agent

Il video di riferimento è corto: un gesto di trascinamento «manda» il contenuto all'agente. Su iOS il pull nativo di Safari (rubber-band / pull-to-refresh) **confligge** con un pull sulla pagina. Per questo il gesto vive sul **composer** (la card della nota), non sullo scroll del documento.

Flusso UI:

1. Luca apre la PWA (icona Home Screen, `display: standalone`).
2. Il composer è in cima (o è la vista principale). Il testo si autosalve in locale (IndexedDB) e, se online, fa `PUT` debounced della draft (400–600 ms).
3. Sotto il campo, un handle visibile («Trascina per inviare» / «Pull to agent») con una soglia di circa 80 px e una traccia di avanzamento.
4. Pointer Events (un dito). `overscroll-behavior-y: none` su `html, body`; niente pull-to-refresh di Safari in standalone.
5. Superata la soglia, rilascio = invio. Sotto soglia = cancel, la draft resta.
6. Feedback: transizione della card, eventuale `navigator.vibrate` (su iOS è limitato o assente: non farci affidamento), stato «Inviata…» / «L'agente sta scrivendo…».
7. Chiamata `POST /notes/{id}/send`. Se la draft non ha ancora un `id` lato server, prima `POST /notes` poi `send` (o un unico `POST /notes` con `send: true` — l'API lo supporta per non fare due round-trip sulla rete cellulare).
8. La risposta arriva via SSE e si appende sotto la nota. Si può aprire il thread (`GET /notes/{id}` + messaggi).
9. Se offline: la draft resta in coda locale; al ritorno rete si invia, con `Idempotency-Key` già assegnata in locale per non duplicare.

Accessibilità: pulsante equivalente «Invia all'agente» per chi non può trascinare, e per VoiceOver.

La stessa `POST /send` è usata dalla tray e dai servizi: il gesto è solo UX della PWA.

---

## 6. Limiti iOS PWA (da progettare intorno, non dopo)

- **Installazione:** su iOS < 26 la PWA «vera» (standalone, push) esiste solo se aggiunta alla Home Screen da Condividi → «Aggiungi a schermata Home», con manifest `display: standalone` (o `fullscreen`). Un tab Safari non ha push e viene sospeso in modo più aggressivo. Da iOS / iPadOS 26 il default di «Aggiungi alla Home Screen» è aprire come web app; resta comunque necessario un manifest (nome, icone, `start_url`, `scope`, `id`).
- **Web Push:** iOS / iPadOS **16.4+**, solo app sulla Home Screen. Il permesso si chiede **da un gesto** (tap su un pulsante «Attiva notifiche»), non all'avvio. Serve un service worker attivo (o, da Safari 18.4, `window.pushManager` / Declarative Web Push). Non serve l'Apple Developer Program. **Niente push silenziosi:** il SW deve chiamare subito `registration.showNotification()`. Dopo 3 push senza notifica visibile Safari **revoca** la subscription. Quindi il push è per «L'agente ha risposto», non per sync nascosto. **Fase 2**, non MVP: in MVP la risposta si vede quando la PWA è aperta.
- **Background:** il service worker non è un'app sempre viva. SSE e polling funzionano solo in primo piano. Chiusa l'app, niente aggiornamento finché non la riapre (o non arriva un push, fase 2).
- **Storage:** IndexedDB e Cache API ci sono, ma iOS può evincere i dati se lo storage non è «persistente» e se l'icona viene tolta dalla Home Screen. Autosave locale + riconciliazione col server.
- **Gesto vs Safari:** vedi §5. Obbligatorio disattivare l'overscroll sulla vista composer.
- **Standalone chrome:** niente barra Safari, sì safe-area (`env(safe-area-inset-*)`), `apple-touch-icon`, `apple-mobile-web-app-capable`. Badge API: supporto incerto, non dipenderci.
- **Non disponibile da PWA:** widget nativi iOS, accesso pieno in background, Live Activities. Un'app SwiftUI resta un'evoluzione futura, non un requisito di questa fase.
- **HTTPS** obbligatorio (Workers lo dà nativamente).

La tray Windows non ha questi limiti: Electron può tenere l'SSE aperto e mostrare un toast anche a popup chiuso.

---

## 7. Contratto API (sintesi)

Specifica completa: [`/workspace/pwa-note-agent/docs/openapi.yaml`](../pwa-note-agent/docs/openapi.yaml) (OpenAPI 3.1). Base path: `/api/v1`.

| Metodo | Path | Uso |
|---|---|---|
| `GET` | `/health` | Liveness, no auth |
| `GET` | `/notes` | Lista (`status`, `cursor`, `limit`, `since`) |
| `POST` | `/notes` | Crea draft; `send=true` crea e invia |
| `GET` | `/notes/{id}` | Dettaglio + ultimi messaggi |
| `PUT` | `/notes/{id}` | Aggiorna draft (titolo/body) |
| `DELETE` | `/notes/{id}` | Soft delete |
| `POST` | `/notes/{id}/send` | Invia all'agente (gesto / tray / servizio) |
| `GET` | `/messages` | Lista (`note_id` obbligatorio, cursor) |
| `POST` | `/messages` | Aggiunge un messaggio (utente o agente con scope) |
| `GET` | `/stream` | SSE, query `cursor` opzionale |
| `POST` | `/webhooks/agent` | Ingresso risposta Grok Bot |

Webhook **uscita** (non è un path del nostro server): documentato in OpenAPI sotto `webhooks.agentOutbound`. Evento `note.sent`, body firmato HMAC, include `note`, `messages` e `callback.reply_url` (`/webhooks/agent`). Retry: 3 tentativi, backoff 5 s / 30 s / 2 min; poi `status=error`.

La routine Grok Bot: trigger webhook con secret/HMAC; elabora; `POST /webhooks/agent` con la service key. Non tiene stato di business: lo rilege dall'API se le serve il thread.

---

## 8. Integrazione tray (DLS-4)

Non si sostituisce il popup X Chat. Si aggiunge un pannello «Note» (tab o voce di menu) che:

- legge `notesApiUrl` + `notesApiToken` da `config.json`;
- apre `GET /stream` (fallback poll);
- elenca le note e il thread;
- opzionale: composizione + stesso `POST /send` dal PC;
- `Notification` nativa Windows all'arrivo di `message.created` con `role=agent`, anche a popup chiuso.

Si fa **dopo** (o in parallelo controllato) l'installazione della tray, e solo con OK di Luca sul ramo della tray. Se la tray non è ancora installata, l'MVP della PWA sta in piedi da solo.

---

## 9. Costi (ordine di grandezza, un utente)

Stime sul piano **Workers Free**, account già esistente. Nessun nuovo abbonamento obbligatorio in fase 1.

| Voce | Incluso nel Free | Uso atteso (Luca, 1 telefono + 1 tray) | Rischio di sforare |
|---|---|---|---|
| Worker requests | 100 000 / giorno | SSE + qualche decina di REST/ora: poche migliaia/giorno | Basso. Il polling a 2 s su 2 client, 16 h, sarebbe ~60 k/giorno: per questo l'SSE è il primario. |
| D1 reads / writes | 5 M / 100 k al giorno | Trascurabile | Trascurabile |
| D1 storage | 5 GB tot., 500 MB/db | Testo, anni di note | Trascurabile |
| Durable Objects req / durata | 100 k req/giorno, 13 000 GB-s/giorno | 2 connessioni SSE con hibernation | Basso se si usa hibernation; evitare `accept()` WS senza hibernation |
| Web Push (fase 2) | APNs è gratis; invio dal Worker | Poche al giorno | Nullo |
| Dominio custom | Opzionale | — | Costo solo se Luca vuole un dominio suo |
| Workers Paid | 5 $/mese | Non necessario in MVP | Solo se in seguito servono limiti più alti o fatturazione mensile più comoda |

Costo atteso MVP: **0 € / mese**, escluso un eventuale dominio. Non creare ora il Worker, il database o i secret.

---

## 10. Piano a fasi (MVP piccolo)

Codice solo dopo OK di Luca su questo design e sulle 3 decisioni sotto. DeepSeek sul branch, mai `main`, nessun deploy autonomo.

**Fase 0 — design (questa).** Documenti in `/workspace/dev-notes/pwa-note-agent.md` e `/workspace/pwa-note-agent/docs/openapi.yaml`. Stop.

**Fase 1 — API + PWA (MVP usabile in primo piano).** Repo `Lvc-IOS/note-agent`, Worker + D1 + Hono, schema, auth a token, path della tabella §7, PWA con composer, autosave, gesto pull, lista e thread, SSE + fallback poll, webhook uscente verso un **endpoint stub** (echo / log) così si testa senza la routine. Script per emettere il primo token. Build e test in locale (`wrangler dev`). Criterio di uscita: dal telefono (Safari, poi «Aggiungi a Home Screen») si scrive, si tira, si vede lo stato e una risposta finta dello stub.

**Fase 2 — Grok Bot vero.** Luca crea (o autorizza a creare) la routine con trigger webhook. Secret `AGENT_WEBHOOK_URL` / `AGENT_WEBHOOK_SECRET` e service key `nts_…` sul Worker. La routine chiama `POST /webhooks/agent`. Deploy solo con OK esplicito.

**Fase 3 — Tray.** Pannello Note + toast su `grokbot-tray` (branch dedicato, dopo o insieme a «installa»). Stesso contratto API.

**Fase 4 — Web Push iOS e igiene.** Permesso su gesto, VAPID, notifica «L'agente ha risposto», rispetto della regola no-silent-push. Revoca chiavi dalla PWA. Passkey / Access se servono. Allegati su R2, re-send, più dispositivi, altri servizi come client delle stesse API.

Fuori scope fino a richiesta: app nativa SwiftUI, widget iOS, multi-utente, fatturazione.

---

## 11. Decisioni per Luca (max 3)

1. **Hostname / account Cloudflare.** Confermiamo Worker + D1 sull'account già usato per guardaroba e iossreviews (`Lbozzardini`), prima su `note-agent.<subdomain>.workers.dev`, e un eventuale dominio custom lo si aggiunge dopo? (Nessun deploy in questa fase: serve solo sapere dove si andrà a creare.)
2. **Perimetro dell'MVP (fase 1).** Solo PWA + API + webhook stub, e Grok Bot + tray arrivano subito dopo in fasi 2–3, oppure vuoi già la routine e/o il pannello tray nel primo taglio?
3. **Nome repo e nome visibile.** Proposta: repo `Lvc-IOS/note-agent`, nome in Home Screen «Note Agent». Va bene o preferisci un altro nome (es. quello che userai a voce)?

---

## 12. Sicurezza e vincoli operativi

- Nessun push su `main`, nessun deploy, nessuna scrittura su account Cloudflare/GitHub da questo documento.
- Secret solo in `wrangler secret` / gestore segreti, mai in git, mai stampati.
- Conferma di Luca prima di creare repo remota, Worker, D1 o routine Grok Bot.
- La tray si tocca solo su un branch, e solo dopo il suo OK (e dopo «installa» se ancora non è sul PC).
