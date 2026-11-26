import "dotenv/config";
import { loadConfig } from "./config.js";

const config = loadConfig();
console.log(`whatsapp-agent: config cargada (modelo ${config.ai.model})`);
