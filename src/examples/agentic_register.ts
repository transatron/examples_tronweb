/**
 * Register a new TransaTron account via POST /api/v1/register.
 * Signs a TRX deposit (not broadcasted) and a short message, then repeats the call until the
 * deposit is confirmed and the reply contains the API keys, password, and account details.
 *
 * Usage: npm run register:stage [email] [txid]
 *
 * Pass the txid of an earlier deposit to continue an interrupted registration, or to register with
 * a deposit that is already on chain. No new deposit is made then.
 */
import { TronWeb } from 'tronweb';
import type { Types } from 'tronweb';
import { formatSun } from '../lib/format.js';
import { config } from '../config/env.js';
import { sleep } from '../lib/sleep.js';
import { createUnauthenticatedTronWeb } from '../lib/tronweb-factory.js';
import { prepareTransaction } from '../lib/tx-prepare.js';
import { register } from '../lib/transatron-api.js';
import type { MutableTransaction, RegisterResponse } from '../types/index.js';

const DEFAULT_DEPOSIT_ADDRESS = 'TFPzL92nmSxLVVNHoL5cbZ6tjSxfuKUBeD';
const DEFAULT_DEPOSIT_AMOUNT_TRX = 30; // 30 TRX
const DEFAULT_REGISTRATION_EMAIL = 'user@example.com';

// Counted from the solidified block, which is about a minute old, so about 3 minutes are left.
// The endpoint accepts 15 seconds (45 for USDT) to 5 minutes from now.
const DEPOSIT_EXPIRATION_SECONDS = 240;
// Longer than the deposit can stay pending: its expiration plus the time to confirm and credit it.
const REGISTER_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_RETRY_SECONDS = 10;
// Temporary refusals: the same deposit may be accepted later.
const RETRY_CODES = ['REGISTER_BUSY', 'SOLIDITY_VIEW_UNAVAILABLE', 'ERROR'];

/** Build and sign the TRX deposit. It is NOT broadcasted: the register endpoint does that. */
async function signDeposit(): Promise<Types.SignedTransaction> {
  // Public TronGrid instance for building & signing the tx (no auth needed)
  const publicTronWeb = new TronWeb({
    fullHost: 'https://api.trongrid.io',
    privateKey: config.PRIVATE_KEY,
  });
  const senderAddress = publicTronWeb.defaultAddress.base58 as string;

  const depositAddress = process.env.REGISTRATION_DEPOSIT_ADDRESS || DEFAULT_DEPOSIT_ADDRESS;
  console.log('Deposit address:', depositAddress);

  const envAmount = process.env.REGISTRATION_DEPOSIT_AMOUNT_TRX;
  const depositAmountTrx = envAmount ? Number(envAmount) : DEFAULT_DEPOSIT_AMOUNT_TRX;
  const depositAmount = depositAmountTrx * 1_000_000;
  console.log('Deposit amount:', formatSun(depositAmount), 'TRX');

  const rawTx = await publicTronWeb.transactionBuilder.sendTrx(
    depositAddress,
    depositAmount,
    senderAddress,
  );
  // Without an API key, TronGrid refuses these requests (HTTP 429) when they are sent in one burst
  await sleep(1500);
  // Replace reference block with solidified (fork-proof) block
  const unsignedTx = await prepareTransaction(publicTronWeb, rawTx as MutableTransaction, {
    expirationSeconds: DEPOSIT_EXPIRATION_SECONDS,
  });
  return publicTronWeb.trx.sign(unsignedTx);
}

/** Repeat the register call for one deposit until it returns the credentials. */
async function registerUntilDone(
  tronWeb: TronWeb,
  email: string,
  txid: string,
  transaction?: Types.SignedTransaction,
): Promise<RegisterResponse> {
  const deadline = Date.now() + REGISTER_TIMEOUT_MS;

  while (Date.now() < deadline) {
    // One signature is valid for 300 seconds; signing every call anew is simpler than tracking that
    const ts = Math.floor(Date.now() / 1000);
    const signature = await tronWeb.trx.signMessageV2(
      `transatron-register:${txid}:${email}:${ts}`,
      config.PRIVATE_KEY,
    );
    const deposit = transaction ? { transaction } : { txid };

    let waitSeconds = DEFAULT_RETRY_SECONDS;
    try {
      const reply = await register(tronWeb, { ...deposit, email, ts, signature });

      if ('spender_api_key' in reply) {
        return reply;
      }
      if ('status' in reply) {
        // SUBMITTED: this call sent the deposit. NOT_YET: not confirmed or not credited yet.
        console.log(`${reply.status}, next call in ${reply.poll_after_seconds}s`);
        waitSeconds = reply.poll_after_seconds;
      } else {
        // Refusals come with HTTP 200, so the code decides
        const otherTxid = reply.message.match(/[0-9a-f]{64}/)?.[0];
        if (otherTxid && otherTxid !== txid) {
          throw new RegisterRefused(
            `${reply.code}: ${reply.message}\nRun again with that deposit: <email> ${otherTxid}`,
          );
        }
        if (!RETRY_CODES.includes(reply.code)) {
          throw new RegisterRefused(`${reply.code}: ${reply.message}`);
        }
        console.log(`${reply.code}: ${reply.message}. Next call in ${waitSeconds}s`);
      }
    } catch (error) {
      if (error instanceof RegisterRefused) throw error;
      // A lost reply or an HTTP error says nothing about the deposit: repeat the call for the SAME
      // deposit, never sign a second one
      const { message, response } = error as {
        message?: string;
        response?: { headers?: Record<string, string> };
      };
      waitSeconds = Number(response?.headers?.['retry-after']) || waitSeconds; // sent with HTTP 429
      console.log(`Call failed (${message}). Next call in ${waitSeconds}s`);
    }
    await sleep(waitSeconds * 1000);
  }

  throw new Error(
    `No credentials after ${REGISTER_TIMEOUT_MS / 60_000} minutes. ` +
      `Do not make a new deposit; continue with this one: <email> ${txid}`,
  );
}

/** A refusal that repeating the same call does not solve. */
class RegisterRefused extends Error {}

(async () => {
  try {
    // Unauthenticated TransaTron instance for the /register call
    const tronWeb = createUnauthenticatedTronWeb();
    // Resolve email (arg override → env override → default). It is signed in this normalized form.
    const email = (process.argv[2] || process.env.REGISTRATION_EMAIL || DEFAULT_REGISTRATION_EMAIL)
      .trim()
      .toLowerCase();
    const earlierTxid = process.argv[3]?.trim().replace(/^0x/i, '').toLowerCase();

    console.log('=== Register New Account ===');
    console.log('Sender:', tronWeb.defaultAddress.base58);
    console.log('Email:', email);

    // Sign the deposit once, outside of the loop
    const transaction = earlierTxid ? undefined : await signDeposit();
    const txid = earlierTxid ?? (transaction as Types.SignedTransaction).txID;

    // In production, store the txid (and the signed transaction) before the first call
    console.log('Deposit txid:', txid);
    console.log('If this script is interrupted, run it again with this email and txid.');

    console.log('\nCalling /api/v1/register until the deposit is confirmed...');
    const result = await registerUntilDone(tronWeb, email, txid, transaction);

    console.log('\n--- Account Details ---');
    console.log('Deposit Address:', result.deposit_address);
    console.log('TFN Balance:', formatSun(result.balance_rtrx), 'TFN');
    console.log('TFU Balance:', formatSun(result.balance_usdt), 'TFU');
    console.log('Energy Price:', result.energy_price_per_unit, 'per unit');
    console.log('Bandwidth Price:', result.bandwidth_price_per_unit, 'per unit');
    console.log('Activation Price:', result.activation_price);

    console.log('\n========================================================');
    console.log('  ADD THE FOLLOWING TO YOUR .env FILE');
    console.log('  Store these credentials now!');
    console.log('========================================================');
    console.log(`TRANSATRON_API_KEY_SPENDER="${result.spender_api_key}"`);
    console.log(`TRANSATRON_API_KEY_NON_SPENDER="${result.non_spender_api_key}"`);
    console.log(`TRANSATRON_USER_EMAIL="${email}"`);
    console.log(`TRANSATRON_USER_PASSWORD="${result.password}"`);
    console.log('========================================================');
    console.log('Done.');
  } catch (error) {
    console.error('Error:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
})();
