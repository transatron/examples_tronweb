import type { Types } from 'tronweb';

/** Response from api/v1/config endpoint. */
export interface AccountingConfig {
  payment_address: string;
  activation_price: number;
  active_coupons_count: number;
  balance_on_coupons_rtrx: number;
  balance_rtrx: number;
  balance_rusdt: number;
  bandwidth_price_per_unit: number;
  energy_price_per_unit: number;
  [key: string]: unknown;
}

/** Response from api/v1/orders endpoint. */
export interface OrdersResponse {
  orders: unknown[];
  [key: string]: unknown;
}

/** Body of api/v1/register: the signed deposit, or the txid of one that was already broadcasted. */
export type RegisterRequest = ({ transaction: Types.SignedTransaction } | { txid: string }) & {
  email: string;
  /** Current unix time in seconds, within 300 seconds of the server time. */
  ts: number;
  /** signMessageV2 of `transatron-register:<txid>:<email>:<ts>` by the sender of the deposit. */
  signature: string;
};

/** The deposit is on its way (HTTP 202): repeat the call. */
export interface RegisterPending {
  status: 'SUBMITTED' | 'NOT_YET';
  tx_hash: string;
  poll_after_seconds: number;
}

/** A refusal. It comes with HTTP 200, like the credentials. */
export interface RegisterRefusal {
  code: string;
  message: string;
}

/** The account was created (HTTP 200). */
export interface RegisterResponse {
  deposit_address: string;
  activation_price: number;
  energy_price_per_unit: number;
  bandwidth_price_per_unit: number;
  balance_rtrx: number;
  balance_usdt: number;
  spender_api_key: string;
  non_spender_api_key: string;
  password: string;
}

export type RegisterReply = RegisterPending | RegisterRefusal | RegisterResponse;
