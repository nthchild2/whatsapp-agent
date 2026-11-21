#!/bin/bash

# Load .env
set -a
source .env
set +a

PORT=${PORT:-3005}

# Kill old processes
lsof -ti:$PORT 2>/dev/null | xargs kill -9 2>/dev/null
pkill -f "ngrok http" 2>/dev/null
sleep 1

# Start ngrok in background
ngrok http $PORT --log=stdout > /dev/null 2>&1 &
NGROK_PID=$!
sleep 2

# Grab the public URL from ngrok's local API
NGROK_URL=$(curl -s http://127.0.0.1:4040/api/tunnels | grep -o '"public_url":"https://[^"]*' | cut -d'"' -f4)

if [ -z "$NGROK_URL" ]; then
  echo "❌ ngrok failed to start"
  kill $NGROK_PID 2>/dev/null
  exit 1
fi

# Auto-update Twilio sandbox webhook
echo "⏳ Updating Twilio webhook..."
TWILIO_RESPONSE=$(curl -s -o /dev/null -w "%{http_code}" \
  -X POST "https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Sandbox.json" \
  -d "SmsUrl=${NGROK_URL}/webhook" \
  -u "${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}")

echo ""
echo "🌐 ngrok: $NGROK_URL"
echo "📱 Webhook: $NGROK_URL/webhook"
echo "📊 Dashboard: $NGROK_URL/dashboard"

if [ "$TWILIO_RESPONSE" = "200" ] || [ "$TWILIO_RESPONSE" = "201" ]; then
  echo "✅ Twilio webhook updated automatically"
else
  echo "⚠️  Couldn't auto-update Twilio (HTTP $TWILIO_RESPONSE)"
  echo "   Paste this manually: $NGROK_URL/webhook"
  echo "$NGROK_URL/webhook" | pbcopy
  echo "   (copied to clipboard)"
fi
echo ""

# Clean up ngrok on exit
trap "kill $NGROK_PID 2>/dev/null; echo ''; echo '🛑 ngrok stopped'" EXIT

# Start the server with hot reload
npx tsx watch src/index.ts
