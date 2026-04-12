import { ensureMasterAccount } from '@/lib/auth/master-account';

async function main() {
  try {
    console.log('Ensuring master account exists...');
    const uid = await ensureMasterAccount();
    console.log(`Success: Master account is ready with UID: ${uid}`);
    process.exit(0);
  } catch (error) {
    console.error('Error ensuring master account:', error);
    process.exit(1);
  }
}

main();
