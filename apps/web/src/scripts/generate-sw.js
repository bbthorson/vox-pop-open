/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs');
const path = require('path');

// public/sw.js is a straight copy of src/sw-template.js. It used to substitute
// Firebase config into the template; Web Push needs none (the VAPID public key
// is used by the page when it subscribes, not by the worker), so this is just
// the copy that keeps the worker out of the bundler and at a fixed URL.
const projectDir = process.cwd();
const templatePath = path.join(projectDir, 'src', 'sw-template.js');
const outputPath = path.join(projectDir, 'public', 'sw.js');

try {
  fs.copyFileSync(templatePath, outputPath);
  console.log('Successfully generated public/sw.js from src/sw-template.js');
} catch (error) {
  console.error('Error generating service worker:', error);
  process.exit(1);
}
