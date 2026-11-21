import twilio from "twilio";

let client: twilio.Twilio;

function getClient(): twilio.Twilio {
  if (!client) {
    client = twilio(
      process.env.TWILIO_ACCOUNT_SID!,
      process.env.TWILIO_AUTH_TOKEN!
    );
  }
  return client;
}

const getFromNumber = () =>
  process.env.TWILIO_WHATSAPP_NUMBER || "whatsapp:+14155238886";

export async function sendTextMessage(
  to: string,
  text: string
): Promise<void> {
  try {
    await getClient().messages.create({
      from: getFromNumber(),
      to: to.startsWith("whatsapp:") ? to : `whatsapp:${to}`,
      body: text,
    });
  } catch (err) {
    console.error("WhatsApp send failed:", err);
  }
}
