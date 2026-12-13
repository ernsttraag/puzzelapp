# Puzzelapp

Samen cryptogrammen oplossen in groepen, live op je telefoon. Iedereen met de link kan meedoen: log in met Google, of speel zonder account met alleen een naam.

- **Groepen**: elke groep heeft zijn eigen puzzels. Alleen leden zien ze (afgedwongen door de toegangsregels van Firebase).
- **Live samen invullen**: letters van anderen verschijnen direct, en je ziet in welk vakje je medespelers staan.
- **Puzzels toevoegen**: scan een puzzel in de Cryptogram scanner in Claude, tik op **Exporteren** en plak de code hier bij **Puzzel toevoegen**.

## Bestanden

| Bestand | Wat het is |
| --- | --- |
| `index.html` | De pagina en de opmaak |
| `app.js` | De werking van de app |
| `config.js` | De instellingen van het Firebase-project |
| `firestore.rules` | De toegangsregels voor de database |
| `vendor/firebase.js` | De Firebase-bibliotheek (versie 13.3.0), ingebouwd zodat de app niet van een externe server afhangt |

## Gebruiken
1. Open https://ernsttraag.github.io/Puzzelapp/, vul je naam in en maak een groep via **Mijn groepen**.
2. Nodig mensen uit: open de groep en kopieer de **code** of de **link**. Wie de link opent, krijgt de vraag om lid te worden.
3. Voeg een puzzel toe: scan hem in de Cryptogram scanner in Claude, tik op **Exporteren**, kopieer de code en plak die hier bij **Puzzel toevoegen**.

## Goed om te weten
- Log in met Google om op al je apparaten dezelfde speler te zijn, met dezelfde puzzels en groepen.
- Je kunt ook zonder account spelen. Je puzzels en groepen zijn dan gekoppeld aan je browser; via het menu kun je later alsnog een Google-account koppelen, en je groepen gaan dan mee.
