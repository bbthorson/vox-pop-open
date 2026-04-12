/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs');
const path = require('path');
const { loadEnvConfig } = require('@next/env');

// Load environment variables from .env files
const projectDir = process.cwd();
loadEnvConfig(projectDir);

const templatePath = path.join(projectDir, 'src', 'sw-template.js');
const outputPath = path.join(projectDir, 'public', 'sw.js');

try {
  let content = fs.readFileSync(templatePath, 'utf8');

  const replacements = {
    'apiKey': process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
    'authDomain': process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
    'projectId': process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
    'storageBucket': process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
    'messagingSenderId': process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
    'appId': process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  };

  // Replace each key's value in the config object
  // We look for patterns like: apiKey: "..."
  // and replace them with apiKey: "ACTUAL_VALUE"
  for (const [key, value] of Object.entries(replacements)) {
    if (!value) {
      console.warn(`Warning: Environment variable for ${key} is not set.`);
    }
    const regex = new RegExp(`${key}:\\s*["'].*?["']`, 'g');
    content = content.replace(regex, `${key}: "${value || ''}"`);
  }

  fs.writeFileSync(outputPath, content);
  console.log(`Successfully generated public/sw.js from src/sw-template.js`);
} catch (error) {
  console.error('Error generating service worker:', error);
  process.exit(1);
}
