// Load environment variables FIRST, before any other imports
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { installConsoleBridge } from './lib/logger.js';

// Get __dirname equivalent for ES modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load .env from the project root (on Render the variables come from the dashboard)
dotenv.config({ path: path.resolve(__dirname, '../.env'), quiet: true } as any);

// From here on every console.* line gets a time, level and source tag.
// Must run before the AI service is imported, because it logs at load time.
installConsoleBridge();
