# tappa

Tappa è una PWA per seguire i propri tragitti e tenere un diario di bordo. Il progetto SvelteKit è alla radice ed è pubblicabile come sito statico.

```sh
npm ci
npm run dev
npm run check
npm run build
npm run preview
```

La modalità offline si verifica con la build di produzione. Apri l'app online, salva un tragitto e aspetta che compaia «Disponibile offline». Poi disattiva la rete e riapri la pagina. Il browser deve aver attivato il service worker e avere spazio per la cache. Il download copre una fascia intorno ai due percorsi a livelli di zoom selezionati.

I tragitti, le tappe, la sessione e il diario sono salvati in IndexedDB. Il backup JSON nel diario permette di trasferire tragitti, tappe e note. Le mappe si riscaricano sul nuovo dispositivo.

Il calcolo iniziale dei percorsi usa [OSRM di FOSSGIS](https://routing.openstreetmap.de/about.html). La cartografia usa [OpenFreeMap](https://openfreemap.org/). Durante il viaggio la posizione viene elaborata sul dispositivo. I servizi pubblici sono soggetti alle rispettive condizioni e disponibilità.

Il workflow GitHub Pages pubblica sullo stesso sito dai branch `master` e `dev`. In GitHub Pages la sorgente di pubblicazione è **GitHub Actions**. Se l'ambiente `github-pages` limita i branch autorizzati, vanno abilitati entrambi. Il workflow legge il sottopercorso di pubblicazione dalle impostazioni di Pages.
