# Puzzelapp

Samen cryptogrammen oplossen in groepen, live op je telefoon. Iedereen met de link kan meedoen, zonder account: je vult alleen een naam in.

- **Groepen**: elke groep heeft zijn eigen puzzels. Alleen leden zien ze (afgedwongen door de toegangsregels van Firebase).
- **Live samen invullen**: letters van anderen verschijnen direct, en je ziet in welk vakje je medespelers staan.
- **Puzzels toevoegen**: scan een puzzel in de Cryptogram scanner in Claude, tik op **Exporteren** en plak de code hier bij **Puzzel toevoegen**.

## Bestanden

| Bestand | Wat het is |
| --- | --- |
| `index.html` | De pagina en de opmaak |
| `app.js` | De werking van de app |
| `config.js` | Hier plak je de instellingen van jouw Firebase-project |
| `firestore.rules` | De toegangsregels voor de database |
| `vendor/firebase.js` | De Firebase-bibliotheek (versie 13.3.0), ingebouwd zodat de app niet van een externe server afhangt |

## Instellen (eenmalig, ongeveer een kwartier)

### 1. Firebase-project maken
1. Ga naar https://console.firebase.google.com en maak een nieuw project (bijvoorbeeld "puzzelapp"). Google Analytics is niet nodig.

### 2. Inloggen met alleen een naam aanzetten
1. Ga in het menu naar **Authentication** → **Aan de slag**.
2. Kies bij **Sign-in method** de aanbieder **Anoniem** (Anonymous) en zet die aan.
3. Ga naar **Authentication** → **Instellingen** → **Geautoriseerde domeinen** en voeg toe: `ernsttraag.github.io`

### 3. Database maken
1. Ga naar **Firestore Database** → **Database maken**.
2. Kies een locatie in Europa (bijvoorbeeld `eur3`) en start in **productiemodus**.
3. Open het tabblad **Regels**, vervang alles door de inhoud van `firestore.rules` en klik op **Publiceren**.

### 4. App koppelen
1. Ga naar **Projectinstellingen** (tandwiel) → **Algemeen** → **Jouw apps** en klik op het webicoon `</>`.
2. Geef de app een naam en registreer hem (Firebase Hosting is niet nodig).
3. Je krijgt een blok `const firebaseConfig = { ... }`. Kopieer de waarden naar `config.js` in deze repository, op de plekken met `VUL-IN`.

### 5. Online zetten met GitHub Pages
1. Zet alle bestanden in de repository (ook de map `vendor`).
2. Ga in GitHub naar **Settings** → **Pages**.
3. Kies bij **Source** voor **Deploy from a branch**, branch **main**, map **/ (root)**, en klik op **Save**.
4. Na een minuut staat de app op: https://ernsttraag.github.io/Puzzelapp/

## Gebruiken
1. Open de link, vul je naam in en maak een groep via **Mijn groepen**.
2. Nodig mensen uit: open de groep en kopieer de **code** of de **link**. Wie de link opent, krijgt de vraag om lid te worden.
3. Voeg een puzzel toe: scan hem in de Cryptogram scanner in Claude, tik op **Exporteren**, kopieer de code en plak die hier bij **Puzzel toevoegen**.

## Goed om te weten
- Je identiteit is gekoppeld aan je browser. Open je de app op een ander apparaat of wis je je browsergegevens, dan ben je een nieuwe speler: word dan opnieuw lid met de groepscode.
- De Firebase-gegevens in `config.js` mogen openbaar zijn; de toegangsregels beschermen de database.
- Het gratis Firebase-abonnement is ruim genoeg voor een puzzelclub.
