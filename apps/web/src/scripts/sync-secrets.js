/* eslint-disable @typescript-eslint/no-require-imports */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const SECRETS_TO_SYNC = [
    'GOOGLE_GENERATIVE_AI_API_KEY'
];

const ENV_FILE = path.join(process.cwd(), '.env.local');

function getSecretValue(secretName) {
    try {
        // Run the firebase command to get the secret
        // Note: The command output usually looks like: "Secret version X contains:\n<value>" or just the value depending on version.
        // We'll try to execute it.
        const output = execSync(`firebase apphosting:secrets:access ${secretName}`, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] });

        // The output might contain "Secret version...". We need to be careful.
        // It seems `firebase apphosting:secrets:access` prints the value to stdout.
        // Let's trim whitespace.
        return output.trim();
    } catch {
        console.warn(`Warning: Could not fetch secret ${secretName}. Make sure you have access and it exists.`);
        return null;
    }
}

function updateEnvFile(key, value) {
    let envContent = '';
    if (fs.existsSync(ENV_FILE)) {
        envContent = fs.readFileSync(ENV_FILE, 'utf-8');
    }

    const regex = new RegExp(`^${key}=.*$`, 'm');

    if (regex.test(envContent)) {
        // Update existing
        envContent = envContent.replace(regex, `${key}=${value}`);
        console.log(`Updated ${key} in .env.local`);
    } else {
        // Append new
        const prefix = envContent.endsWith('\n') || envContent === '' ? '' : '\n';
        envContent += `${prefix}${key}=${value}\n`;
        console.log(`Added ${key} to .env.local`);
    }

    fs.writeFileSync(ENV_FILE, envContent);
}

function main() {
    console.log("Syncing secrets from Firebase App Hosting...");

    for (const secret of SECRETS_TO_SYNC) {
        console.log(`Fetching ${secret}...`);
        const value = getSecretValue(secret);

        if (value) {
            updateEnvFile(secret, value);
        }
    }

    console.log("Done.");
}

main();
