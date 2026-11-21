import "dotenv/config";
import express from "express";
import { handleMessage } from "./agent.js";
import { sendTextMessage } from "./whatsapp.js";
import { loadMenu } from "./menu.js";
import dashboard from "./dashboard.js";

const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(express.json());
app.use(dashboard);

// Twilio WhatsApp webhook — receives incoming messages
app.post("/webhook", async (req, res) => {
  // Twilio expects a TwiML response, empty is fine
  res.type("text/xml").send("<Response></Response>");

  try {
    const from = req.body.From as string; // "whatsapp:+521..."
    const userText = req.body.Body as string;

    if (!from || !userText) return;

    console.log(`[${from}] ${userText}`);

    const reply = await handleMessage(from, userText);

    console.log(`[→ ${from}] ${reply}`);
    await sendTextMessage(from, reply);
  } catch (err) {
    console.error("Error handling message:", err);
  }
});

// Local test endpoint — send a message without WhatsApp
app.post("/test", async (req, res) => {
  const { phone, message } = req.body;
  if (!phone || !message) {
    res.status(400).json({ error: "Need phone and message fields" });
    return;
  }
  const reply = await handleMessage(phone, message);
  res.json({ reply });
});

const PORT = parseInt(process.env.PORT || "3001");

loadMenu();
app.listen(PORT, () => {
  console.log(`Ordering agent running on :${PORT}`);
  console.log(`AI provider: ${process.env.OPENAI_BASE_URL || "http://localhost:11434/v1"}`);
  console.log(`Model: ${process.env.AI_MODEL || "llama3.2:3b"}`);
  console.log(`Twilio WhatsApp sandbox ready`);
  console.log(`Dashboard: http://localhost:${PORT}/dashboard`);
  console.log(`POST /test to try without WhatsApp`);
});
