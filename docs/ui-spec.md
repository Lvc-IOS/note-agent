# UI spec — Note Agent PWA (redesign)

Obiettivo: app iPhone "nativa-like", curata, NON look IA generico (niente gradienti neon/glassmorphism a tappeto, niente emoji decorative). Stile: editoriale/strumentale, superfici piatte con bordo sottile, tipografia forte, un solo accento + giallo "segnale" per il lancio.

## Principi
- Dark di default; tema chiaro con `[data-theme="light"]` su `<html>`, `[data-theme="dark"]` forza scuro; se manca l'attributo segue `prefers-color-scheme`.
- Font: **Geist Variable** (UI) e **Geist Mono Variable** (stati, timestamp, contatori), importati in `styles/tokens.css` con `@import "@fontsource-variable/geist"; @import "@fontsource-variable/geist-mono";`. Titoli grandi 34px/700 con `letter-spacing:-0.03em`; mono uppercase 11px `letter-spacing:.06em` per chip e tempi.
- Safe-area iOS: `env(safe-area-inset-*)` esposti come `--safe-top`, `--safe-bottom`. `viewport-fit=cover` gia' presente. Altezza `100dvh`.
- Movimento: una sola curva `--ease-out: cubic-bezier(.2,.7,.2,1)`; molla `--spring` = `linear(0, 0.18 7%, 0.52 14%, 0.86 22%, 1.06 30%, 1.12 36%, 1.08 43%, 1.02 52%, 0.99 62%, 1.0 75%, 1)`; durate `--dur-1:150ms --dur-2:280ms --dur-3:520ms`. `prefers-reduced-motion: reduce` => nessuna animazione di movimento (solo fade/istantaneo), niente pulsazioni.
- Nessuna libreria di animazione: solo CSS + Web Animations/transizioni. Nessuna nuova dipendenza (solo react, react-dom).
- Testi UI in italiano. Target touch >= 44px. `-webkit-tap-highlight-color: transparent`, `overscroll-behavior: none`, `user-select: none` sugli elementi UI (non sui testi dei messaggi).

## Token CSS (in `styles/tokens.css`, `:root` = scuro)
`--bg:#0b0b0d; --surface:#141417; --surface-2:#1b1b1f; --surface-3:#242429; --border:rgba(255,255,255,.08); --border-strong:rgba(255,255,255,.16); --text:#f3f3f5; --text-2:#a4a4ad; --text-3:#6c6c76; --accent:#8c6cff; --accent-ink:#ffffff; --launch:#ffd60a; --danger:#ff5d5d; --ok:#3ddc97; --warn:#ffb020; --info:#6aa6ff;`
Stati: `--st-draft:#8b8b95; --st-queued:#ffb020; --st-processing:#6aa6ff; --st-done:#3ddc97; --st-error:#ff5d5d;`
Chiaro: `--bg:#f4f4f7; --surface:#ffffff; --surface-2:#f0f0f4; --surface-3:#e6e6ec; --border:rgba(0,0,0,.08); --border-strong:rgba(0,0,0,.18); --text:#101014; --text-2:#55555f; --text-3:#8a8a94; --accent:#6a45ff;` e stati un po' piu' scuri (`--st-queued:#c77700; --st-processing:#2b6fe0; --st-done:#14a06a; --st-error:#d93636; --st-draft:#6f6f79`).
Altri: `--radius-s:10px; --radius-m:16px; --radius-l:24px; --font-ui:"Geist Variable", system-ui, -apple-system, sans-serif; --font-mono:"Geist Mono Variable", ui-monospace, monospace; --safe-top:env(safe-area-inset-top,0px); --safe-bottom:env(safe-area-inset-bottom,0px);`

## Contratto classi (tutti i file TSX/CSS devono usare ESATTAMENTE questi nomi)
- Shell: `.app` (flex column, height 100dvh), `.screen` (area scrollabile, padding-bottom = altezza dock + safe-bottom via `--dock-h`, default 220px), `.app-header` (sticky, sfondo `--bg` con bordo inferiore sottile solo a scroll; contiene `.app-header__title` (h1 34px) e `.app-header__actions`), `.icon-btn` (44x44, rotondo, bordo sottile, `aria-label` obbligatorio), `.live[data-state="live|polling|offline"]` con `.live__dot` (pulsa solo se live) e `.live__label` mono.
- Filtri a schede: `.seg` (contenitore scroll orizzontale, pill) con `.seg__item[aria-selected="true|false"]`.
- Lista: `.note-list`, `.note-card[data-status][data-new="true"]` (card `--surface`, bordo, radius-m, barra colore stato a sinistra 3px), `.note-card__top`, `.note-card__title`, `.note-card__preview` (2 righe, line-clamp), `.note-card__meta`. Il nuovo ingresso (`data-new="true"`) anima con `--spring` da translateY(-12px) scale(.96).
- Chip stato: `.chip[data-status="draft|queued|processing|done|error"]` con `.chip__dot` (pulsa se `processing`/`queued`), testo mono uppercase. Etichette IT: draft "Bozza", queued "In coda", processing "In corso", done "Completata", error "Errore".
- Tempo: `.time` (mono, `--text-3`).
- Skeleton: `.skeleton` (shimmer), `.skeleton--line`, `.skeleton--card`. Vuoto: `.empty`, `.empty__art` (SVG), `.empty__title`, `.empty__text`.
- Toast: `.toast-region` (fixed in alto sotto safe-top, centrato), `.toast[data-kind="error|info|success"]` (entra con spring, esce con fade), `role="status"`/`aria-live="polite"`.
- Thread: `.thread` (schermata a tutta altezza che entra da destra con translateX), `.thread__header` (back `.icon-btn`, titolo, `.chip`), `.thread__body` (scroll), `.bubble[data-role="user|agent|system"]` (user a destra accento, agent a sinistra `--surface-2`, system centrato mono piccolo), `.bubble__meta` (mono), `.typing` con 3 `.typing__dot` (onda, visibile quando la nota e' queued/processing).
- Composer/dock: `.dock` (fixed bottom 0, padding-bottom `--safe-bottom`, sfondo con sfumatura verso `--bg`), `.composer[data-state="idle|pulling|armed|launching|sending"]` (card `--surface`, radius-l, bordo, ombra; CSS custom props impostate da JS: `--pull` 0..1 e `--pull-y` in px), `.composer__handle` (area a TUTTA larghezza in cima alla card, altezza 56px, `touch-action:none`, cursor grab), `.composer__grip` (pillola 40x5), `.composer__chevrons` (3 chevron animati verso l'alto, in loop lento; fermi con reduced-motion), `.composer__hint` (testo mono: "TRASCINA IN ALTO PER INVIARE" / armed "RILASCIA PER LANCIARE" / launching "INVIATA"), `.composer__track` + `.composer__bar` (barra soglia: larghezza = `--pull`, diventa `--launch` quando `armed`), `.composer__field` (textarea grande, min 3 righe, max ~8, 17px), `.composer__footer` (contatore caratteri mono a sinistra, `.btn-primary` "Invia" a destra), `.launch-ghost` (clone della card che vola verso l'alto durante `launching`).
- Bottoni/campi: `.btn-primary` (accento, 48px, radius-m), `.btn-ghost`, `.field` (label + input).
- Setup: `.setup`, `.setup__card`, `.setup__logo` (usa `/icon-192.png` 64px radius 16px).

## Gesto pull-to-agent (verso l'ALTO)
- Il gesto parte da `.composer__handle` (Pointer Events + `setPointerCapture`). Trascinando verso l'alto: `dist = pullUpDistance(startY, currentY)` (con resistenza oltre soglia), `progress = pullProgress(dist)`. La card si "stacca": `transform: translateY(calc(var(--pull-y) * -1)) scale(calc(1 + var(--pull) * .015))`, ombra piu' marcata, `.composer__bar` cresce.
- Soglia `PULL_THRESHOLD = 80` px. Superata: stato `armed`, `haptic('tick')` UNA volta (navigator.vibrate(10) se disponibile), hint e barra cambiano colore. Tornando sotto soglia: stato `pulling` di nuovo.
- Rilascio sopra soglia: stato `launching`: animazione di lancio con molla (`.launch-ghost` o la card stessa: translateY verso -110vh con `--spring`/ease, scale .92, opacity->0 ~420ms), `haptic('launch')` (pattern [12,40,24]), poi crea la nota con `client.createNote({body, source:'pwa', send:true}, idempotencyKey)`; la nota restituita viene passata a `onSent(note)` e App la inserisce subito in lista (stato `queued`, `data-new="true"`) con scroll in cima. Composer si resetta (bozza cancellata) con ingresso a molla dal basso.
- Rilascio sotto soglia: ritorno a 0 con molla; nessun invio.
- Pulsante "Invia" = stessa azione senza drag (stessa animazione di lancio, `aria-label="Invia all'agente"`), disabilitato se testo vuoto/invio in corso.
- Errore di rete: la card torna indietro con molla, bozza intatta, toast d'errore ("Nessuna rete: nota salvata, riprova"). Con `prefers-reduced-motion`: niente traslazioni di lancio, solo fade e stato testuale.
