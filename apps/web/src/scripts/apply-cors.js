/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-unused-vars */
const admin = require('firebase-admin');
const fs = require('fs');
const path = require('path');

// Initialize Firebase Admin with service account
const serviceAccountPath = path.join(process.cwd(), 'service-account.json');

if (!fs.existsSync(serviceAccountPath)) {
  console.error('Error: service-account.json not found in root directory.');
  process.exit(1);
}

const serviceAccount = require(serviceAccountPath);

// Initialize App
const app = admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  // We use the project ID from the service account to infer the storage bucket
  storageBucket: `${serviceAccount.project_id}.firebasestorage.app`
});

const bucketName = `${serviceAccount.project_id}.firebasestorage.app`;
console.log(`Initialized Admin SDK for ${serviceAccount.project_id}`);
console.log(`Targeting bucket: ${bucketName}`);

async function applyCors() {
  try {
    const bucket = admin.storage().bucket(bucketName);

    // Read cors.json
    const corsPath = path.join(process.cwd(), 'cors.json');
    let corsConfig = [];

    if (fs.existsSync(corsPath)) {
      console.log('Reading cors.json...');
      corsConfig = JSON.parse(fs.readFileSync(corsPath, 'utf8'));
    } else {
      console.log('cors.json not found, using default...');
      corsConfig = [
        {
          "origin": ["*"],
          "method": ["GET"],
          "maxAgeSeconds": 3600,
          "responseHeader": ["Content-Type", "Access-Control-Allow-Origin"]
        }
      ];
    }

    console.log('Applying CORS configuration:', JSON.stringify(corsConfig, null, 2));

    await bucket.setCorsConfiguration(corsConfig);

    console.log('✅ CORS configuration successfully applied!');
    console.log('Note: It may take a few minutes for changes to propagate.');
  } catch (error) {
    console.error('❌ Failed to apply CORS:', error);
  }
}

applyCors();
