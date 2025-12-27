const { 
    default: makeWASocket, 
    useMultiFileAuthState, 
    DisconnectReason, 
    fetchLatestBaileysVersion 
} = require("@whiskeysockets/baileys");
const admin = require("firebase-admin");
const pino = require("pino");
const { Boom } = require("@hapi/boom");
const readline = require("readline");

// --- 1. FIREBASE SETUP ---
// Apni serviceAccountKey.json file isi folder mein rakhen
const serviceAccount = require("./serviceAccountKey.json");

admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();

// Input lene ke liye setup
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const question = (text) => new Promise((resolve) => rl.question(text, resolve));

async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_session');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: "silent" }),
        printQRInTerminal: false, // Hum manually handle karenge
        browser: ["Chrome (Linux)", "NeonBot", "1.0.0"],
    });

    // --- PAIRING CODE LOGIC (SAB SE AHAM) ---
    if (!sock.authState.creds.registered) {
        console.log("---------------------------------------------------");
        console.log("SWAAGAT HAI! KAISE CONNECT KARNA CHAHTE HAIN?");
        console.log("1. QR Code Scan karke");
        console.log("2. Phone Number Pairing Code se");
        console.log("---------------------------------------------------");
        
        const choice = await question("Type '1' or '2': ");

        if (choice === '2') {
            let phoneNumber = await question("Apna WhatsApp Number likhen (With Country Code, e.g., 923140943604): ");
            phoneNumber = phoneNumber.replace(/[^0-9]/g, '');

            if (phoneNumber.length < 10) {
                console.log("Ghalat number! Bot restart karen.");
                process.exit();
            }

            // Requesting Pairing Code
            setTimeout(async () => {
                let code = await sock.requestPairingCode(phoneNumber);
                code = code?.match(/.{1,4}/g)?.join("-") || code;
                console.log(`\n✅ AAPKA PAIRING CODE HAI: ${code}`);
                console.log("WhatsApp Kholen -> Linked Devices -> Link with Phone Number me ye code dalen.\n");
            }, 3000);
        } else {
            // Agar QR select kiya
            sock.ev.on('connection.update', (s) => {
                if (s.qr) {
                    console.log("\n👉 QR CODE SCAN KAREN:\n");
                    require('qrcode-terminal').generate(s.qr, { small: true });
                }
            });
        }
    }

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === "close") {
            const shouldReconnect = (lastDisconnect.error instanceof Boom) ? 
                lastDisconnect.error.output.statusCode !== DisconnectReason.loggedOut : true;
            if (shouldReconnect) startBot();
        } else if (connection === "open") {
            console.log("\n✅ [SUCCESS] WHATSAPP BOT CONNECT HO GAYA HAI!");
            listenToOTPRequests(sock);
        }
    });

    // --- 3. FIREBASE LISTENER ---
    function listenToOTPRequests(socket) {
        console.log("🤖 Ghost Bot is watching Firebase for OTP requests...");
        
        db.collection('otp_auth').where('status', '==', 'pending').onSnapshot(snap => {
            snap.forEach(async (doc) => {
                const data = doc.data();
                const userPhone = doc.id; // Phone number e.g. 923xxxxxxxx

                const message = `🎰 *NEON ELITE CASINO* \n\nAapka VIP Verification code hai: \n\n🔑  *${data.code}* \n\nIsay app mein dalkar Rs. 177 Bonus claim karein. Ye code kisi ko mat batayen.`;

                try {
                    const jid = `${userPhone}@s.whatsapp.net`;
                    await socket.sendMessage(jid, { text: message });
                    
                    // Firebase mein status badal den taake dubara na bhejay
                    await db.collection('otp_auth').doc(userPhone).update({ status: 'sent' });
                    console.log(`✉️ OTP Code ${data.code} sent to ${userPhone}`);
                } catch (e) {
                    console.error("Failed to send message to " + userPhone, e);
                }
            });
        });
    }
}

startBot();