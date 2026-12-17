# AniMine

## Desktop macOS

Su un Mac con chip Apple Silicon e macOS 13 o successivo, scarica lo ZIP **macOS-arm64** dalla [release di AniMine](https://github.com/dnsmzztt/animine/releases/latest), estrailo e trascina `AniMine.app` in Applicazioni. Il pacchetto ha una firma ad hoc e non è notarizzato da Apple. macOS potrebbe bloccarne l'apertura. Puoi anche creare l'app dai sorgenti seguendo i passaggi qui sotto.

L'app include Electron e non richiede Node.js per l'uso. Premi **⌘F** per cercare un titolo. Alla chiusura dell'ultima finestra AniMine salva i progressi ed esce, liberando la porta locale `127.0.0.1:18787`.

Per creare la build su un Mac con macOS 13 o successivo, installa gli strumenti da riga di comando di Xcode e Node.js 22.12 o successivo con npm. Dal terminale nella cartella del progetto esegui

```sh
npm ci
npm run build:mac
open dist/AniMine.app
```

La build locale usa l'architettura del Mac in uso e finisce in `dist/AniMine.app`. Per l'altra architettura usa `npm run build:mac-arm64` (Apple Silicon) o `npm run build:mac-x64` (Intel): il comando scarica e verifica il runtime Electron giusto e crea `dist/mac-arm64/AniMine.app` o `dist/mac-x64/AniMine.app`. I preferiti e i progressi si trovano in `~/Library/Application Support/AniMine/library`, fuori dall'app.

## Desktop Windows

Scarica lo ZIP per Windows dalla [release di AniMine](https://github.com/dnsmzztt/animine/releases/latest), estrai tutta la cartella e apri `AniMine.exe`. L’app include il proprio runtime e gestisce il servizio su `127.0.0.1:18787` per tutta la durata della finestra.

## Aggiornamenti desktop

Se usi la 0.4.0 o una versione precedente, installa una volta la 0.5.0 o una versione successiva dal relativo ZIP. Da quel momento AniMine cerca automaticamente l'ultima release stabile di GitHub all’avvio e ogni quattro ore. Il controllo non richiede un account GitHub.

1. Dalla Home premi l’icona di download accanto a **Fonti**. Quando c’è una nuova versione il pulsante si evidenzia e sulle finestre più larghe mostra **Aggiorna**.
2. Scegli **Scarica**. Puoi chiudere il pannello durante il download. AniMine verifica la dimensione, l’impronta SHA-256 e la versione del pacchetto per il tuo computer.
3. Premi **Installa e riavvia** quando vuoi chiudere l’app e passare alla versione nuova. Se scegli **Più tardi**, il pacchetto resta disponibile fino alla chiusura dell’app.

Tieni l’app in una posizione scrivibile. Su Windows conserva la cartella `AniMine` dello ZIP separata dagli altri file. Su Mac sposta `AniMine.app` in Applicazioni prima di aprirla. Preferiti e progressi sono nel profilo utente, fuori dalla cartella del programma. Il pulsante compare solo nelle app desktop distribuite.

## Sviluppare su Windows e macOS

Installa Git e Node.js 22.12 o successivo con npm. Apri un terminale nella cartella in cui vuoi tenere il progetto ed esegui

```powershell
git clone https://github.com/dnsmzztt/animine.git
cd animine
npm ci
npm run desktop
```

Il frontend è in `public/`, le integrazioni delle fonti in `sources.js` e `source-domains.js`, il server in `server.js` e la persistenza in `store.js`. L’avvio e la build desktop si trovano in `desktop/`.

Per riprendere su un PC dove hai già clonato il progetto, salva e pubblica prima le modifiche dal PC su cui hai lavorato. Nell’altro clone esegui `git pull --ff-only` con la copia di lavoro pulita, poi `npm ci` se sono cambiate le dipendenze.

Per verificare le modifiche esegui `npm test` su entrambi i sistemi. Puoi creare la versione Windows anche da macOS. In questo caso il comando scarica e verifica il runtime Windows x64 senza sostituire quello per Mac.

```powershell
npm run build:windows
```

Trovi l’eseguibile in `dist/AniMine/AniMine.exe`. Per distribuirlo, comprimi l’intera cartella `dist/AniMine/` insieme a DLL, licenze e risorse.

### Pubblicare aggiornamenti

Usa una versione numerica `X.Y.Z` nei file npm, nelle due build e nel tag `vX.Y.Z`. Per preparare gli ZIP da un Mac Apple Silicon, dopo aver eseguito entrambe le build usa nomi nuovi per ogni versione.

```sh
version=$(node -p "require('./package.json').version")
cd dist
ditto -c -k --norsrc --keepParent AniMine.app "AniMine-${version}-macOS-arm64.zip"
zip -q -X -r "AniMine-${version}-Windows-x64.zip" AniMine -x '*/.DS_Store' '*/._*'
```

Allega i due archivi alla stessa release di `dnsmzztt/animine` e pubblicala come **Latest** dopo aver controllato gli hash. Il client seleziona il nome esatto per sistema e architettura e usa il campo `digest` di GitHub. Le bozze, le prerelease e le versioni già installate o più vecchie non vengono proposte.

## Android e Google TV

L'APK funziona su telefoni, tablet e Google TV o Android TV con Android 7 o successivo. Contiene lo stesso server e la stessa interfaccia del desktop, eseguiti da Node per Android ([nodejs-mobile](https://github.com/nodejs-mobile/nodejs-mobile)). Il server risponde solo all'app: ascolta su `127.0.0.1` e chiede una chiave nuova a ogni avvio.

Per installarlo su una TV, abilita le origini sconosciute per l'app che usi per aprire il file, ad esempio un file manager, oppure installalo dal computer con `adb install AniMine-X.Y.Z-Android.apk`. Sulla TV si usa con il telecomando: frecce, OK, Indietro e i tasti play/pausa e avanti/indietro nel player.

I download continuano anche con lo schermo spento, con una notifica di avanzamento. Con **Cambia cartella** scegli la memoria del dispositivo o una chiavetta o un disco USB collegato. Android dà all'app una cartella propria su ogni disco: i download stanno in `Android/data/it.animine.app/files/AniMine-downloads` e vengono cancellati se disinstalli l'app.

Per creare l'APK servono il JDK 17, l'SDK Android con la piattaforma 35, l'NDK 27.0.12077973 e CMake. Scrivi i percorsi in `android/local.properties`:

```properties
sdk.dir=/percorso/android-sdk
cmake.dir=/percorso/cmake
```

Poi esegui

```sh
npm run build:android
```

Il primo comando scarica Node per Android (circa 57 MB) e ne verifica l'impronta. L'APK firmato si trova in `android/app/build/outputs/apk/release/app-release.apk` e prende la versione da `package.json`. La chiave di firma non sta nel repository: la build la legge da `~/.animine/android/signing.properties` (con `storeFile`, `storePassword`, `keyAlias`, `keyPassword`) o dal file indicato in `ANIMINE_ANDROID_SIGNING`. Usa sempre la stessa chiave: Android installa un aggiornamento solo se è firmato come la versione già presente. Senza chiave la build usa quella di debug, che va bene solo per le prove.

## Versione web

Con Node installato, esegui `node server.js` e apri [AniMine in locale](http://localhost:8787). Il server web usa la cartella `data` del progetto. L’app desktop usa la cartella `library` nel profilo applicativo di AniMine. Puoi scegliere una cartella dati con la variabile d’ambiente `ANIMINE_DATA_DIR`.

## Download e visione offline

Nell'app desktop puoi scaricare gli episodi dal menu **⋯** di ogni episodio: **Scarica** prende quell'episodio, **Scarica 3 episodi da qui** anche i due successivi. Un'icona sulla riga indica gli episodi scaricati, in coda o con un errore. Gli episodi scaricati si riproducono dal disco anche senza rete, con gli stessi marcatori di sigle e recap.

La sezione **Download** mostra lo spazio usato, il limite (10 GB all'inizio) e la cartella. Il pulsante **Libera spazio** elimina in un colpo gli episodi già visti, i download non riusciti o incompleti, oppure tutto; ogni voce dice quanto spazio libera. Con **Cambia cartella** puoi scegliere anche una chiavetta USB o un disco esterno, spostando i download esistenti o lasciandoli dove sono. Se il disco viene scollegato gli episodi restano in elenco come non disponibili e tornano riproducibili quando lo ricolleghi. Mentre guardi un episodio in streaming la coda si ferma, poi riprende da sola. Un download interrotto, anche chiudendo l'app, riparte dal punto raggiunto.

I download stanno nella cartella `downloads` del profilo di AniMine, fuori dall'app, e sopravvivono agli aggiornamenti. Nella versione web i download sono spenti: si attivano avviando il server con `ANIMINE_DOWNLOADS_DIR` impostata su una cartella del computer che esegue il server. In quel caso la cartella non si può cambiare dalla pagina.

## Comandi

In Home, **Ultime uscite → Vedi tutte** apre gli episodi della fonte selezionata. Su AnimeUnity puoi caricare le pagine precedenti con **Carica altre uscite**. Su AnimeSaturn trovi gli episodi del feed RSS. Seleziona una copertina per aprire la puntata nell’edizione indicata. **Aggiorna** ricarica le uscite più recenti.

**Continua a guardare** raccoglie in Home le serie di entrambe le fonti con l’ultima puntata lasciata a metà. Quando finisci una puntata, la scheda passa da sola alla successiva con l’etichetta **Prossimo**. La serie esce dalla riga solo quando l’hai completata. Passando sopra una scheda puoi segnare la puntata come vista oppure toglierla dalla riga. In entrambi i casi l’avviso offre **Annulla**. Una serie tolta ricompare se la guardi di nuovo. Per i salvataggi più vecchi, AniMine recupera il titolo dai preferiti o dal catalogo in Home.

AniMine distingue sempre due tipi di progresso. Il progresso dell’episodio è una linea rossa sotto l’immagine, accompagnata dai minuti che mancano alla fine. Il progresso della serie è una barra viola con un segmento per episodio, accompagnata dalla percentuale. La percentuale si riferisce quindi sempre alla serie.

Nella pagina di una serie, il pulsante ⋯ accanto a un episodio, o il clic destro, permette di segnarlo come visto o da vedere e di segnare come visti tutti gli episodi fino a quello.

La **Cronologia** raggruppa per giorno le serie che hai guardato, con gli episodi visti e il completamento della serie. Puoi cercare una serie e filtrare quelle in corso o completate. In alto trovi il tempo di visione e gli episodi degli ultimi 7 giorni, oltre alle serie completate. Dal menu ⋯ puoi esportare un backup di preferiti e progressi, importarlo su un altro computer o cancellare la cronologia. L’importazione unisce i dati e mantiene, per ogni episodio, il progresso più recente.

Quando una serie nei preferiti ha un episodio nuovo, su **Preferiti** compare un pallino rosso e la scheda mostra il numero dell’episodio. L’app desktop invia anche una notifica di sistema. AniMine controlla le ultime uscite della fonte attiva ogni 30 minuti.

Nelle serie con più di 24 voci, digita il numero in **Vai all’episodio**. Premi Invio per raggiungere la puntata e ancora Invio per riprodurla. Puoi indicare anche una puntata speciale come `4,5` o un numero incluso in un episodio doppio.

Nella libreria puoi spostare il focus con le frecce e aprire un titolo con Invio. Nel player, con il focus sul video, le frecce orizzontali spostano la riproduzione di dieci secondi. La freccia verso il basso raggiunge i controlli. Spazio e K comandano la riproduzione, M l’audio e F il fullscreen. S salta l’intro quando compare il pulsante e N passa all’episodio successivo. Esc torna alla serie. Premi `?` per vedere tutte le scorciatoie.

Sul desktop trovi l’elenco degli episodi accanto al video. Sul telefono in verticale è sotto il player. Ogni riga indica se una puntata è in visione, è stata completata o ha un punto di ripresa. Puoi regolare la velocità dalla barra video e l’avanzamento automatico dal pannello Episodi.

## Sigle e recap

Durante la riproduzione, **Salta recap** e **Salta intro** restano visibili nel tratto corrispondente anche quando scompare la barra del player. Per saltarli automaticamente, apri **Sigle e recap** dal pannello Episodi o in alto a destra a schermo intero e attiva **Salta intro e recap in automatico**.

Con **Avanzamento automatico** attivo, all’inizio dell’outro parte un conto alla rovescia di 8 secondi. Premi **Prossima puntata** per passare subito alla successiva oppure **Resta** per guardare anche le scene dopo la sigla. La pausa ferma il conto. Se vai oltre la fine dell’outro, il timer scompare e la riproduzione continua fino alla fine della puntata. Se la sigla non è identificata, il conto parte negli ultimi 8 secondi del video. Sull’ultima puntata **Salta outro** porta alla fine della sigla.

AniMine usa prima i tempi dell’episodio forniti dalla fonte. Per cercare quelli mancanti su [AniSkip](https://api.aniskip.com/docs) invia l’ID MyAnimeList della serie, il numero dell’episodio e la durata del video. Puoi disattivare la ricerca in **Sigle e recap**. Se manca il tempo dell’intro puoi avanzare manualmente di 90 secondi con **Salta intro · +1:30**.

Per una serie senza tempi precisi puoi indicare l’inizio e la fine dell’intro o del recap e dell’outro in **Sigle e recap**. Inserisci il minuto e il secondo della puntata oppure usa **Qui** nel punto desiderato. Ad esempio, se la sigla va da `21:00` a `22:30` e poi la storia continua, inserisci entrambi i tempi. Se la sigla arriva fino alla fine del video basta **Inizio outro**. AniMine salva questi tempi sul dispositivo e li usa solo per completare quelli mancanti in puntate della stessa edizione con durata simile.

## Verifica dei progressi

Le icone vengono da [Tabler Icons](https://tabler.io/icons) (licenza MIT). Dopo aver aggiunto un nome in `scripts/build-icons.js`, esegui `npm run icons` per rigenerare `public/icons.svg`.

Esegui `npm test` per verificare anche la selezione dei tempi delle sigle e il conto alla rovescia, oltre ai feed delle uscite, ai domini delle fonti, alla lettura dei dati precedenti e all’ordine dei salvataggi.
