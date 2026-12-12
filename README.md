# AniMine

## Desktop Windows

Scarica lo ZIP per Windows dalla [release di AniMine](https://github.com/dnsmzztt/animine/releases/latest), estrai tutta la cartella e apri `AniMine.exe`. L’app include il proprio runtime e gestisce il servizio su `127.0.0.1:18787` per tutta la durata della finestra.

## Sviluppare su un altro PC

Su Windows installa Git e Node.js 22.12 o successivo con npm. Apri un terminale nella cartella in cui vuoi tenere il progetto ed esegui:

```powershell
git clone https://github.com/dnsmzztt/animine.git
cd animine
npm ci
npm run desktop
```

Il frontend è in `public/`, le integrazioni delle fonti in `sources.js` e `source-domains.js`, il server in `server.js` e la persistenza in `store.js`. L’avvio e la build desktop si trovano in `desktop/`.

Per riprendere su un PC dove hai già clonato il progetto, salva e pubblica prima le modifiche dal PC su cui hai lavorato. Nell’altro clone esegui `git pull --ff-only` con la copia di lavoro pulita, poi `npm ci` se sono cambiate le dipendenze.

Per verificare le modifiche e costruire la versione distribuibile:

```powershell
npm test
npm run build:windows
```

Trovi l’eseguibile in `dist/AniMine/AniMine.exe`. Per distribuirlo, comprimi l’intera cartella `dist/AniMine/` insieme a DLL, licenze e risorse.

## Versione web

Con Node installato, esegui `node server.js` e apri [AniMine in locale](http://localhost:8787). Il server web usa la cartella `data` del progetto. L’app desktop usa la cartella `library` nel profilo applicativo di AniMine. Puoi scegliere una cartella dati con la variabile d’ambiente `ANIMINE_DATA_DIR`.

## Comandi

In Home, **Ultime uscite → Vedi tutte** apre gli episodi della fonte selezionata. Su AnimeUnity puoi caricare le pagine precedenti con **Carica altre uscite**. Su AnimeSaturn trovi gli episodi del feed RSS. Seleziona una copertina per aprire la puntata nell’edizione indicata. **Aggiorna** ricarica le uscite più recenti.

**Continua a guardare** raccoglie in Home le serie di entrambe le fonti con l’ultima puntata lasciata a metà. Seleziona una scheda per riprendere dal punto salvato. Per i salvataggi più vecchi, AniMine recupera il titolo dai preferiti o dal catalogo in Home. Le altre serie compaiono dopo la prossima visione.

Nelle serie con più di 24 voci, digita il numero in **Vai all’episodio**. Premi Invio per raggiungere la puntata e ancora Invio per riprodurla. Puoi indicare anche una puntata speciale come `4,5` o un numero incluso in un episodio doppio.

Nella libreria puoi spostare il focus con le frecce e aprire un titolo con Invio. Nel player, con il focus sul video, le frecce orizzontali spostano la riproduzione di dieci secondi. La freccia verso il basso raggiunge i controlli. Spazio e K comandano la riproduzione, M l’audio e F il fullscreen. Esc torna alla serie.

Sul desktop trovi l’elenco degli episodi accanto al video. Sul telefono in verticale è sotto il player. Ogni riga indica se una puntata è in visione, è stata completata o ha un punto di ripresa. Puoi regolare la velocità dalla barra video e l’avanzamento automatico dal pannello Episodi.

## Verifica dei progressi

Esegui `npm test` per verificare i feed delle uscite, i domini delle fonti, la lettura dei dati precedenti e l’ordine dei salvataggi.
