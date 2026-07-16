import fs from 'fs';
import path from 'path';

const rootDir = process.cwd();
const docsDir = path.join(rootDir, 'docs');
const specsDir = path.join(rootDir, 'specs');

const markdownRegex = /\[[^\]]+\]\(([^)]+)\)/g;

let totalLinksChecked = 0;
let brokenLinksFound = 0;

function checkPath(linkTarget, sourceFile) {
  // Ignore HTTP/HTTPS, mailto, tel, etc.
  if (/^(https?|mailto|tel):/i.test(linkTarget)) {
    return;
  }

  // Ignore page-only anchors like "#prerequisites"
  if (linkTarget.startsWith('#')) {
    return;
  }

  // Normalize absolute file URLs: file:///Users/brad-htd/Code/vp/vox-pop/docs/foo.md
  // Strip the protocol and replace workspace absolute prefix with local rootDir
  let targetPath = linkTarget;
  if (targetPath.startsWith('file://')) {
    targetPath = targetPath.replace(/^file:\/\//, '');
    // If the path contains the hardcoded user home workspace dir, align it with rootDir
    if (targetPath.includes('/Code/vp/vox-pop/')) {
      const relativePart = targetPath.split('/Code/vp/vox-pop/')[1];
      targetPath = path.join(rootDir, relativePart);
    }
  }

  // Strip query parameters and anchor fragments (e.g., path.md#section -> path.md)
  targetPath = targetPath.split('#')[0].split('?')[0];

  if (!targetPath) {
    return;
  }

  // Resolve absolute vs relative paths
  let absoluteTarget;
  if (path.isAbsolute(targetPath)) {
    absoluteTarget = targetPath;
  } else {
    absoluteTarget = path.resolve(path.dirname(sourceFile), targetPath);
  }

  totalLinksChecked++;

  if (!fs.existsSync(absoluteTarget)) {
    console.error(`❌ Broken link in ${path.relative(rootDir, sourceFile)}: "${linkTarget}" (resolved to: ${path.relative(rootDir, absoluteTarget)})`);
    brokenLinksFound++;
  }
}

function processFile(filePath) {
  const content = fs.readFileSync(filePath, 'utf-8');
  let match;
  // Reset regex state
  markdownRegex.lastIndex = 0;
  
  while ((match = markdownRegex.exec(content)) !== null) {
    const linkTarget = match[1];
    checkPath(linkTarget, filePath);
  }
}

function walkDir(dirPath) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'archive') {
        continue; // Skip historical archives
      }
      walkDir(fullPath);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      processFile(fullPath);
    }
  }
}

console.log('🔍 Checking markdown links...');

// Check root md files
const rootFiles = ['README.md', 'CLAUDE.md'];
for (const file of rootFiles) {
  const fullPath = path.join(rootDir, file);
  if (fs.existsSync(fullPath)) {
    processFile(fullPath);
  }
}

// Check directories
if (fs.existsSync(docsDir)) walkDir(docsDir);
if (fs.existsSync(specsDir)) walkDir(specsDir);

console.log(`\n📊 Audit Complete: Checked ${totalLinksChecked} links.`);
if (brokenLinksFound > 0) {
  console.error(`❌ Failed: Found ${brokenLinksFound} broken markdown link(s).`);
  process.exit(1);
} else {
  console.log('✅ Success: All links are valid.');
  process.exit(0);
}
