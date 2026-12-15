// Instellingen van de Firebase-webapp "Puzzelapp".
// Deze waarden zijn niet geheim: de toegangsregels in firestore.rules beschermen de gegevens.
export const firebaseConfig = {
  apiKey: "AIzaSyAdgiTHvmmoiO40NmxEYf22n3RJNE8LuHw",
  authDomain: "puzzelapp-601a5.firebaseapp.com",
  projectId: "puzzelapp-601a5",
  storageBucket: "puzzelapp-601a5.firebasestorage.app",
  messagingSenderId: "1095549620473",
  appId: "1:1095549620473:web:2fba65bc1cd7a514091228",
  measurementId: "G-9EHSK3T8PJ"
};

// Adres van de scan-server (Cloudflare Worker), bijv. "https://puzzelapp-scan.jouwnaam.workers.dev". Leeg = scannen uit.
export const scanUrl = "https://puzzelapp-scan.ernst-traag-463.workers.dev";
