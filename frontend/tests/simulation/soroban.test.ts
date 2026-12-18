import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  TransactionBuilder,
  Account,
  Networks,
  Asset,
  Operation,
  FeeBumpTransaction,
  Transaction,
} from '@stellar/stellar-sdk';
import { createSorobanSimulationTransport } from '../../src/server/simulation/soroban';

const SOURCE = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const DEST = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';

function buildTx(networkPassphrase: string): Transaction {
  const account = new Account(SOURCE, '1');
  return new TransactionBuilder(account, {
    fee: '100',
    networkPassphrase,
  })
    .addOperation(
      Operation.payment({
        destination: DEST,
        asset: Asset.native(),
        amount: '1',
      }),
    )
    .setTimeout(30)
    .build();
}

function buildFeeBumpTx(networkPassphrase: string): FeeBumpTransaction {
  const inner = buildTx(networkPassphrase);
  return TransactionBuilder.buildFeeBumpTransaction(
    SOURCE,
    '200',
    inner,
    networkPassphrase,
  );
}

function mockRpcFetch(passphrase: string, simulateResult: unknown) {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const method = body.method;
    if (method === 'getNetwork') {
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { passphrase, protocolVersion: 22 } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (method === 'simulateTransaction') {
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: body.id, result: simulateResult }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  });
}

describe('createSorobanSimulationTransport', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('rejects simulation with NETWORK_MISMATCH when RPC passphrase differs', async () => {
    const tx = buildTx(Networks.TESTNET);
    globalThis.fetch = mockRpcFetch(Networks.PUBLIC, {
      results: [{ xdr: '', auth: [] }],
      minResourceFee: '100',
      latestLedger: 1,
    }) as unknown as typeof fetch;

    const transport = createSorobanSimulationTransport({
      rpcUrl: 'https://rpc.example.com',
      networkPassphrase: Networks.TESTNET,
    });

    await expect(transport.simulate(tx.toXDR())).rejects.toMatchObject({
      code: 'NETWORK_MISMATCH',
    });
  });

  it('simulates a FeeBumpTransaction by unwrapping innerTransaction and reports combined fee', async () => {
    const feeBump = buildFeeBumpTx(Networks.TESTNET);
    globalThis.fetch = mockRpcFetch(Networks.TESTNET, {
      results: [{ xdr: '', auth: [] }],
      minResourceFee: '150',
      latestLedger: 1,
    }) as unknown as typeof fetch;

    const transport = createSorobanSimulationTransport({
      rpcUrl: 'https://rpc.example.com',
      networkPassphrase: Networks.TESTNET,
    });

    const result = await transport.simulate(feeBump.toXDR());
    expect(result).toBeDefined();
    expect(result.fee).toBeGreaterThanOrEqual(150);
  });
});
