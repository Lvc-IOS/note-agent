# note-agent

PWA iPhone ("Note Agent") + API REST + webhook verso l'agente (Grok Bot). Design: `docs/design.md`, contratto: `docs/openapi.yaml`.

Stato: **MVP in locale** (PWA + API + webhook stub). Nessun deploy, nessuna risorsa Cloudflare creata: `wrangler.jsonc` ha un `database_id` placeholder.

## Sviluppo locale
```bash
npm install
npx wrangler types --include-runtime=true worker-configuration.d.ts   # se cambi wrangler.jsonc
echo "AGENT_WEBHOOK_SECRET=<segreto-dev>" > .dev.vars                  # gitignored
npm run db:migrate:local
node scripts/issue-key.mjs --name iphone-dev --kind user               # stampa il token una volta, scrive .local-keys/iphone-dev.sql
npx wrangler d1 execute note-agent --local --file .local-keys/iphone-dev.sql
npm run build && npx wrangler dev                                      # PWA + API su http://127.0.0.1:8787
```
Con `STUB_AGENT=true` (default in wrangler.jsonc) il webhook uscente viene gestito da uno stub in-process che verifica la firma HMAC e risponde dopo ~1,5 s.

## Verifiche
```bash
npm run typecheck   # worker + app
npm test            # vitest nel runtime Workers (D1 + Durable Object locali)
npm run build       # PWA (manifest + service worker)
BASE=http://127.0.0.1:8787 TOKEN_USER=... TOKEN_SERVICE=... npm run test:smoke
```

## Prima del deploy (serve OK di Luca)
1. `wrangler d1 create note-agent` e sostituire `database_id`.
2. `wrangler d1 migrations apply note-agent --remote`.
3. Secret: `AGENT_WEBHOOK_SECRET`, `AGENT_WEBHOOK_URL` (routine Grok Bot, fase 2); `STUB_AGENT=false` in produzione.
4. Emettere le chiavi (`issue-key.mjs`) ed eseguire l'SQL sul DB remoto.

## Note di design / limiti noti
- SSE su Durable Object: una connessione SSE tiene vivo il DO (non va in hibernation come i WebSocket). Per un utente basta, ma due client aperti tutto il giorno possono avvicinarsi ai 13.000 GB-s/giorno del piano Free: la PWA apre lo stream solo in primo piano; per la tray (fase 3) valutare WebSocket con hibernation.
- Rate limit in-memory per isolate (best effort).
- Web Push iOS, pannello tray e routine Grok Bot reale: fasi successive.
