# AnyMine

> **Progetto indipendente di studio, senza scopo di lucro.** AnyMine consulta cataloghi di terzi. L’autore del progetto non rivendica diritti sui cataloghi o sulle opere che vi compaiono. Usa l’app solo con fonti autorizzate e contenuti che hai il diritto di guardare o scaricare. [Diritti, fonti e segnalazioni](AVVISO.md)

AnyMine riunisce anime, film e serie TV su macOS e Windows. La Home combina le uscite e la classifica del giorno. Ogni sezione ha la propria riga **Continua a guardare**. La ricerca riunisce le fonti e conserva i risultati disponibili anche se una fonte è temporaneamente offline.

- **Anime** usa AnimeUnity e AnimeSaturn. Puoi scaricare episodi e guardarli offline.
- **Film** e **Serie TV** usano solo StreamingCommunity per impostazione predefinita. Con l’aggiornamento anche le serie passano a StreamingCommunity. Le sezioni che avevi disattivato restano spente.
- **Novità serie TV** mostra in Home e in Serie TV i titoli aggiunti di recente da StreamingCommunity.
- **Apri file** associa un video del dispositivo al film o alla puntata selezionata. Il progresso resta salvato. Al riavvio devi selezionare di nuovo il file.

### Domini di StreamingCommunity

In **Fonti → StreamingCommunity** trovi l’indirizzo in uso e quelli di riserva. Puoi aggiungere un dominio manualmente. All’avvio AnyMine prova l’ultimo indirizzo funzionante oppure il primo della lista. Se un dominio reindirizza a un altro, l’app controlla il catalogo di destinazione prima di salvarlo. Durante l’uso, se l’indirizzo smette di rispondere, AnyMine prova un altro dominio verificato. Il passaggio conserva il titolo e la puntata selezionati. Se nessun dominio risponde, puoi riprovare da **Fonti**.

### Schede e riproduzione

Le scelte in **Fonti** valgono per la Home, la ricerca, le schede, le notifiche dei nuovi episodi e la riproduzione. Eurostreaming è disattivato per impostazione predefinita. Puoi riattivarlo da **Fonti → Eurostreaming → Serie TV**. Se disattivi tutte le fonti di una sezione, i preferiti, la cronologia e i file locali restano disponibili.

Se attivi entrambe le fonti TV, puoi scegliere quale provare per prima con **Inverti**. Con **Tutte le fonti**, AnyMine può passare alla seconda se la prima non risponde. Il filtro del catalogo permette di limitare temporaneamente la scelta a una sola fonte. L’app verifica gli indirizzi all’avvio e ogni quattro ore, tranne quelli di Eurostreaming che controlla su richiesta.

I titoli della fonte precedente restano in libreria, con preferiti e progressi. Alla prima apertura AnyMine cerca una corrispondenza per titolo, tipo e anno nel nuovo catalogo. I file già scaricati restano disponibili offline.

La ricerca e le righe della Home aprono una pagina completa per ogni film e serie. **Indietro** ripristina i risultati. Per una serie puoi scegliere stagione e puntata o riprendere da dove eri rimasto.

Anime, Film e Serie TV usano lo stesso player, anche con **Apri file**. Puoi regolare il volume e la velocità, spostarti nella barra di avanzamento e passare a schermo intero. Usa **Spazio** per la pausa, **←** e **→** per saltare 10 secondi, **M** per l’audio e **F** per lo schermo intero. Il video può richiedere il contesto della fonte. In questo caso il processo desktop lo gestisce in una sessione isolata e nell’area di visione mostra solo il video, con i comandi di AnyMine. Se nessuna fonte fornisce un video compatibile, l’app segnala che il video non è disponibile.

### Libreria condivisa

Premi il **cuore** sul banner, sulla copertina o nella scheda per aggiungere o rimuovere un preferito. Il cuore pieno indica un titolo salvato. Anime, Film e Serie TV mostrano una riga **Preferiti** quando hai salvato almeno un titolo della sezione. Il cuore nella barra in alto apre la raccolta completa, divisa per categoria.

In **Continua a guardare**, la **×** nasconde un titolo dalla Home e dalla sua sezione. La cronologia conserva il punto di ripresa e la scheda torna nella riga quando riprendi la visione. La **✓** segna il film o la puntata come visti. Puoi annullare entrambe le operazioni dall’avviso.

Per eliminare anche il punto di ripresa, usa la **×** nella **Cronologia** del giorno o il menu **⋯** sulla scheda del titolo per azzerare l'intera serie. Dal menu della singola puntata puoi segnarla come vista, da vedere o segnare tutte le precedenti fino a quella. Per le stagioni con più di 24 puntate puoi usare **Vai all’episodio**.

La cronologia, le statistiche degli ultimi sette giorni e il backup dei preferiti e dei progressi includono le tre sezioni. Restano leggibili anche i backup precedenti. Per le serie TV preferite AnyMine controlla ogni 30 minuti se il catalogo ha pubblicato nuove puntate. Il primo controllo serve come riferimento e non invia notifiche per gli episodi già disponibili.

## Passaggio ad AnyMine 1.0.0

- **Mac con AnyMine 0.7.0 o 0.7.1**. Le versioni pubbliche verificano il vecchio identificativo e non possono installare la 1.0.0 dal pulsante. Chiudi l’app, scarica una volta lo [ZIP per il tuo Mac](https://github.com/dnsmzztt/anymine/releases/tag/v1.0.0) e sostituisci `AnyMine.app`. Dalla 1.0.0 puoi usare di nuovo il pulsante Aggiornamenti.
- **Windows con AnyMine 0.7.0 o 0.7.1**. Apri **Aggiornamenti di AnyMine**, poi **Scarica** e **Installa e riavvia**.
- **Versioni desktop precedenti alla 0.7.0**. Scarica una volta lo ZIP per il tuo sistema.

Al primo avvio AnyMine importa nel nuovo profilo la libreria e le preferenze esistenti e sposta i download interni. I volumi esterni vengono riconosciuti quando li ricolleghi. Il profilo di prova AnyMine Preview resta separato.

## Desktop macOS

Su macOS 13 o successivo scarica lo ZIP **macOS-arm64** per Apple Silicon o **macOS-x64** per Intel dalla [release di AnyMine](https://github.com/dnsmzztt/anymine/releases/latest), estrailo e trascina `AnyMine.app` in Applicazioni. Il pacchetto ha una firma ad hoc e non è notarizzato da Apple. macOS potrebbe bloccarne l'apertura. Puoi anche creare l'app dai sorgenti seguendo i passaggi qui sotto.

L'app include Electron e non richiede Node.js per l'uso. Premi **⌘F** per cercare un titolo. Alla chiusura dell'ultima finestra AnyMine salva i progressi ed esce, liberando la porta locale `127.0.0.1:18787`.

Per creare la build su un Mac con macOS 13 o successivo, installa gli strumenti da riga di comando di Xcode e Node.js 22.12 o successivo con npm. Dal terminale nella cartella del progetto esegui

```sh
npm ci
npm run build:mac
open dist/AnyMine.app
```

La build locale crea `dist/AnyMine.app` per l’architettura del Mac, anche se Node.js gira con Rosetta. Il profilo si trova in `~/Library/Application Support/AnyMine`.

Per preparare la versione Intel su Apple Silicon esegui `npm run build:mac-x64`. Otterrai `dist/AnyMine-<versione>-macOS-x64.zip`. Su un Mac Intel, `npm run build:mac-arm64` produce `dist/AnyMine-<versione>-macOS-arm64.zip`. La build controlla versione e architettura di Electron e scarica il runtime richiesto solo se quello locale non corrisponde. Verifica anche la firma e l’architettura dell’app estratta dallo ZIP in una cartella temporanea. In `dist` resta una sola app avviabile.

## Desktop Windows

Scarica lo ZIP per Windows dalla [release di AnyMine](https://github.com/dnsmzztt/anymine/releases/latest), estrai tutta la cartella e apri `AnyMine.exe`. L’app include il proprio runtime e gestisce il servizio su `127.0.0.1:18787` per tutta la durata della finestra.

## Aggiornamenti desktop

AnyMine cerca automaticamente l'ultima release stabile di GitHub all’avvio e ogni quattro ore. Il controllo non richiede un account GitHub.

1. Dalla Home premi **Aggiornamenti di AnyMine** accanto a **Fonti**. Il pulsante si evidenzia quando è disponibile un aggiornamento.
2. Scegli **Scarica**. Puoi chiudere il pannello durante il download. AnyMine verifica la dimensione, l’impronta SHA-256 e la versione del pacchetto per il tuo computer.
3. Premi **Installa e riavvia** quando vuoi chiudere l’app e passare alla versione nuova. Se scegli **Più tardi**, il pacchetto resta disponibile fino alla chiusura dell’app.

Tieni l’app in una posizione scrivibile. Su Windows conserva la cartella `AnyMine` dello ZIP separata dagli altri file. Su Mac sposta `AnyMine.app` in Applicazioni prima di aprirla. Preferiti e progressi sono nel profilo utente, fuori dalla cartella del programma. Il pulsante compare solo nelle app desktop distribuite.

## Sviluppare su Windows e macOS

Installa Git e Node.js 22.12 o successivo con npm. Apri un terminale nella cartella in cui vuoi tenere il progetto ed esegui

```powershell
git clone https://github.com/dnsmzztt/anymine.git
cd anymine
npm ci
npm run desktop
```

Il frontend è in `public/`, le integrazioni delle fonti in `sources.js` e `source-domains.js`, il server in `server.js` e la persistenza in `store.js`. L’avvio e la build desktop si trovano in `desktop/`.

Per riprendere su un PC dove hai già clonato il progetto, salva e pubblica prima le modifiche dal PC su cui hai lavorato. Nell’altro clone esegui `git pull --ff-only` con la copia di lavoro pulita, poi `npm ci` se sono cambiate le dipendenze.

Per verificare le modifiche esegui `npm test` su entrambi i sistemi. Su Mac, dopo la build, `npm run test:desktop:layout` controlla la navigazione, le classifiche e i menu offline. La build opzionale `npm run build:preview:mac` usa il profilo separato e crea `dist/preview/AnyMine.app` con i contenuti dimostrativi. Puoi creare la versione Windows anche da macOS. In questo caso il comando scarica e verifica il runtime Windows x64 senza sostituire quello per Mac.

```powershell
npm run build:windows
```

Trovi l’eseguibile in `dist/AnyMine/AnyMine.exe`. Per distribuirlo, comprimi l’intera cartella `dist/AnyMine/` insieme a DLL, licenze e risorse.

### Pubblicare aggiornamenti

Usa una versione numerica `X.Y.Z` nei file npm, nelle build e nel tag `vX.Y.Z`. Su Apple Silicon usa questi comandi per preparare i tre archivi. La build Intel crea e verifica direttamente il suo ZIP.

```sh
npm run build:mac-arm64
npm run build:mac-x64
npm run build:windows
version=$(node -p "require('./package.json').version")
cd dist
ditto -c -k --norsrc --keepParent AnyMine.app "AnyMine-${version}-macOS-arm64.zip"
zip -q -X -r "AnyMine-${version}-Windows-x64.zip" AnyMine -x '*/.DS_Store' '*/._*'
```

Allega i tre archivi alla stessa release di `dnsmzztt/anymine` e pubblicala come **Latest** dopo aver controllato gli hash. Il client seleziona il nome esatto per sistema e architettura e usa il campo `digest` di GitHub. Le bozze, le prerelease e le versioni già installate o più vecchie non vengono proposte.

## Android e Google TV

La versione disponibile per Android e Google TV è [AnyMine 0.7.1](https://github.com/dnsmzztt/anymine/releases/tag/v0.7.1). La release 1.2.1 riguarda macOS e Windows. Finché manca l’APK della versione più recente, l’app Android può segnalare che l’aggiornamento non è ancora disponibile.

I sorgenti Android usano il nuovo identificativo `it.anymine.app`. Un APK con questo identificativo si installerà come app separata anche con la stessa firma. Tieni installata la 0.7.1 per conservare i suoi dati e i video offline. Android impedisce alla nuova app di leggere il profilo privato della precedente.

AnyMine per Android 7 o successivo include la sezione Anime e usa [Node per Android](https://github.com/nodejs-mobile/nodejs-mobile). Il server locale ascolta su `127.0.0.1` e richiede una chiave generata a ogni avvio. Per installare la nuova build su Google TV o Android TV puoi usare `adb install -r app-release.apk`. Il telecomando gestisce la navigazione e la riproduzione.

I download continuano anche con lo schermo spento, con una notifica di avanzamento. Con **Cambia cartella** scegli la memoria del dispositivo o una chiavetta o un disco USB collegato. Android dà all'app una cartella propria su ogni disco: i download stanno in `Android/data/it.anymine.app/files/AnyMine-downloads` e vengono cancellati se disinstalli l'app.

Per creare l'APK servono il JDK 17, l'SDK Android con la piattaforma 35, l'NDK 27.0.12077973 e CMake. Scrivi i percorsi in `android/local.properties`:

```properties
sdk.dir=/percorso/android-sdk
cmake.dir=/percorso/cmake
```

Poi esegui

```sh
npm run build:android
```

Il primo comando scarica Node per Android (circa 57 MB) e ne verifica l'impronta. L'APK firmato si trova in `android/app/build/outputs/apk/release/app-release.apk` e prende la versione da `package.json`. La chiave di firma non sta nel repository: la build la legge da `~/.anymine/android/signing.properties` (con `storeFile`, `storePassword`, `keyAlias`, `keyPassword`) o dal file indicato in `ANYMINE_ANDROID_SIGNING`. Usa sempre la stessa chiave: Android installa un aggiornamento solo se è firmato come la versione già presente. Senza la chiave originale la build di rilascio si interrompe.

## Versione web

Con Node installato, esegui `node server.js` e apri [AnyMine in locale](http://localhost:8787). La versione web include la sezione Anime. Il server web usa la cartella `data` del progetto. L’app desktop usa la cartella `library` nel profilo applicativo di AnyMine. Puoi scegliere una cartella dati con la variabile d’ambiente `ANYMINE_DATA_DIR`.

## Download e visione offline

Nella sezione Anime puoi scaricare gli episodi dal menu **⋯** di ogni episodio. **Scarica** prende quell'episodio, **Scarica 3 episodi da qui** anche i due successivi. Un'icona sulla riga indica gli episodi scaricati, in coda o con un errore. Gli episodi scaricati si riproducono dal disco anche senza rete, con gli stessi marcatori di sigle e recap.

Per **Film** e **Serie TV**, **Scarica** compare nel player quando la fonte offre un flusso pubblico MP4 o HLS compatibile. Le riproduzioni legate a una sessione della fonte non offrono questa opzione. La coda riparte al termine dello streaming. La scheda preferisce la copia locale e da **Download** puoi avviare un titolo anche senza rete. L’avanzamento automatico si ferma se manca la puntata successiva.

La sezione **Download** mostra lo spazio usato, il limite (10 GB all'inizio) e la cartella. Il pulsante **Libera spazio** elimina in un colpo gli episodi già visti, i download non riusciti o incompleti, oppure tutto; ogni voce dice quanto spazio libera. Con **Cambia cartella** puoi scegliere anche una chiavetta USB o un disco esterno, spostando i download esistenti o lasciandoli dove sono. Se il disco viene scollegato gli episodi restano in elenco come non disponibili e tornano riproducibili quando lo ricolleghi. Mentre guardi un episodio in streaming la coda si ferma, poi riprende da sola. Un download interrotto, anche chiudendo l'app, riparte dal punto raggiunto.

I download stanno nella cartella `downloads` del profilo di AnyMine, fuori dall'app, e sopravvivono agli aggiornamenti. Nella versione web i download sono spenti: si attivano avviando il server con `ANYMINE_DOWNLOADS_DIR` impostata su una cartella del computer che esegue il server. In quel caso la cartella non si può cambiare dalla pagina.

## Comandi della sezione Anime

In Anime, **Ultime uscite → Vedi tutte** apre gli episodi della fonte selezionata. Su AnimeUnity puoi caricare le pagine precedenti con **Carica altre uscite**. Su AnimeSaturn trovi gli episodi del feed RSS. Seleziona una copertina per aprire la puntata nell’edizione indicata. **Aggiorna** ricarica le uscite più recenti.

**Continua a guardare** raccoglie in Home le serie di entrambe le fonti con l’ultima puntata lasciata a metà. Quando finisci una puntata, la scheda passa da sola alla successiva con l’etichetta **Prossimo**. La serie esce dalla riga solo quando l’hai completata. Passando sopra una scheda puoi segnare la puntata come vista oppure toglierla dalla riga. In entrambi i casi l’avviso offre **Annulla**. Una serie tolta ricompare se la guardi di nuovo. Per i salvataggi più vecchi, AnyMine recupera il titolo dai preferiti o dal catalogo in Home.

AnyMine distingue sempre due tipi di progresso. Il progresso dell’episodio è una linea sotto l’immagine, accompagnata dai minuti che mancano alla fine. Il progresso della serie è una barra viola con un segmento per episodio, accompagnata dalla percentuale. La percentuale si riferisce quindi sempre alla serie.

Nella pagina di una serie, il pulsante ⋯ accanto a un episodio, o il clic destro, permette di segnarlo come visto o da vedere e di segnare come visti tutti gli episodi fino a quello.

La **Cronologia** raggruppa per giorno le serie che hai guardato, con gli episodi visti e il completamento della serie. Puoi cercare una serie e filtrare quelle in corso o completate. In alto trovi il tempo di visione e gli episodi degli ultimi 7 giorni, oltre alle serie completate. Dal menu ⋯ puoi esportare un backup di preferiti e progressi, importarlo su un altro computer o cancellare la cronologia. L’importazione unisce i dati e mantiene, per ogni episodio, il progresso più recente.

Quando una serie nei preferiti ha un episodio nuovo, su **Preferiti** compare un pallino rosso e la scheda mostra il numero dell’episodio. L’app desktop invia anche una notifica di sistema. AnyMine controlla le ultime uscite della fonte attiva ogni 30 minuti.

Nelle serie con più di 24 voci, digita il numero in **Vai all’episodio**. Premi Invio per raggiungere la puntata e ancora Invio per riprodurla. Puoi indicare anche una puntata speciale come `4,5` o un numero incluso in un episodio doppio.

Nella libreria puoi spostare il focus con le frecce e aprire un titolo con Invio. Nel player, con il focus sul video, le frecce orizzontali spostano la riproduzione di dieci secondi. La freccia verso il basso raggiunge i controlli. Spazio e K comandano la riproduzione, M l’audio e F il fullscreen. S salta l’intro quando compare il pulsante e N passa all’episodio successivo. Esc torna alla serie. Premi `?` per vedere tutte le scorciatoie.

Sul desktop trovi l’elenco degli episodi accanto al video. Sul telefono in verticale è sotto il player. Ogni riga indica se una puntata è in visione, è stata completata o ha un punto di ripresa. Puoi regolare la velocità dalla barra video e l’avanzamento automatico dal pannello Episodi.

## Sigle e recap

Durante la riproduzione, **Salta recap** e **Salta intro** restano visibili nel tratto corrispondente anche quando scompare la barra del player. Per saltarli automaticamente, apri **Sigle e recap** dal pannello Episodi o in alto a destra a schermo intero e attiva **Salta intro e recap in automatico**.

Con **Avanzamento automatico** attivo, all’inizio dell’outro parte un conto alla rovescia di 8 secondi. Premi **Prossima puntata** per passare subito alla successiva oppure **Resta** per guardare anche le scene dopo la sigla. La pausa ferma il conto. Se vai oltre la fine dell’outro, il timer scompare e la riproduzione continua fino alla fine della puntata. Se la sigla non è identificata, il conto parte negli ultimi 8 secondi del video. Sull’ultima puntata **Salta outro** porta alla fine della sigla.

Per le serie TV puoi impostare manualmente i tempi o usare il salto dell’intro di 90 secondi. Il conto alla rovescia usa l’outro quando è noto. La ricerca tramite AniSkip e la scelta fra doppiaggio e sottotitoli dipendono dai dati disponibili nella sezione Anime.

Per gli Anime, AnyMine usa prima i tempi dell’episodio forniti dalla fonte. Per cercare quelli mancanti su [AniSkip](https://api.aniskip.com/docs) invia l’ID MyAnimeList della serie, il numero dell’episodio e la durata del video. Puoi disattivare la ricerca in **Sigle e recap**. Se manca il tempo dell’intro puoi avanzare manualmente di 90 secondi con **Salta intro · +1:30**.

Per una serie senza tempi precisi puoi indicare l’inizio e la fine dell’intro o del recap e dell’outro in **Sigle e recap**. Inserisci il minuto e il secondo della puntata oppure usa **Qui** nel punto desiderato. Ad esempio, se la sigla va da `21:00` a `22:30` e poi la storia continua, inserisci entrambi i tempi. Se la sigla arriva fino alla fine del video basta **Inizio outro**. AnyMine salva questi tempi sul dispositivo e li usa solo per completare quelli mancanti in puntate della stessa edizione con durata simile.

## Verifica dei progressi

Le icone vengono da [Tabler Icons](https://tabler.io/icons) (licenza MIT). Dopo aver aggiunto un nome in `scripts/build-icons.js`, esegui `npm run icons` per rigenerare `public/icons.svg`.

Esegui `npm test` per verificare anche la selezione dei tempi delle sigle e il conto alla rovescia, oltre ai feed delle uscite, ai domini delle fonti, alla lettura dei dati precedenti e all’ordine dei salvataggi.
