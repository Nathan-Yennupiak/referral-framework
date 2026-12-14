// The Fabric Gateway client side of the M5a toolchain proof.
//
// Fabric terms: a *gateway* is a service inside each peer; this client connects to it over gRPC with TLS, as a user
// of one organisation (an X.509 certificate and its private key, issued by the test network's cryptogen tool).
// *Evaluate* asks one peer to run a read-only function. *Submit* has the peers endorse (sign) the result, sends it to
// the ordering service, and waits until the peer reports that the transaction was committed in a block.
import * as grpc from "@grpc/grpc-js";
import { connect, hash, signers, type Contract, type Gateway } from "@hyperledger/fabric-gateway";
import { createPrivateKey } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export interface OrgEndpoint {
  mspId: string;
  domain: string;
  peer: string;
  port: number;
}

export const ORG1: OrgEndpoint = { mspId: "Org1MSP", domain: "org1.example.com", peer: "peer0.org1.example.com", port: 7051 };
export const ORG2: OrgEndpoint = { mspId: "Org2MSP", domain: "org2.example.com", peer: "peer0.org2.example.com", port: 9051 };

export const CHANNEL = "mychannel";
export const CHAINCODE = "hello";

export interface Connection {
  org: OrgEndpoint;
  gateway: Gateway;
  contract: Contract;
  close(): void;
}

async function onlyFile(dir: string, suffix = ""): Promise<string> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`expected exactly one file in ${dir}, found ${files.length}`);
  return join(dir, files[0]!);
}

/**
 * Connect to `org`'s peer at localhost as that organisation's User1. `organizationsDir` is the test network's generated
 * `organizations/` folder (read in place, never copied into the repository).
 */
export async function openConnection(organizationsDir: string, org: OrgEndpoint): Promise<Connection> {
  const orgDir = join(organizationsDir, "peerOrganizations", org.domain);
  const tlsRoot = await readFile(join(orgDir, "peers", org.peer, "tls", "ca.crt"));
  const userMsp = join(orgDir, "users", `User1@${org.domain}`, "msp");
  const certificate = await readFile(await onlyFile(join(userMsp, "signcerts"), ".pem"));
  const privateKey = createPrivateKey(await readFile(await onlyFile(join(userMsp, "keystore"))));

  const client = new grpc.Client(`localhost:${org.port}`, grpc.credentials.createSsl(tlsRoot), {
    // The peer's TLS certificate names the peer's host name; we reach it through a port published on localhost.
    "grpc.ssl_target_name_override": org.peer,
  });
  const gateway = connect({
    client,
    identity: { mspId: org.mspId, credentials: certificate },
    signer: signers.newPrivateKeySigner(privateKey),
    hash: hash.sha256,
    evaluateOptions: () => ({ deadline: Date.now() + 5_000 }),
    endorseOptions: () => ({ deadline: Date.now() + 15_000 }),
    submitOptions: () => ({ deadline: Date.now() + 5_000 }),
    commitStatusOptions: () => ({ deadline: Date.now() + 60_000 }),
  });
  const contract = gateway.getNetwork(CHANNEL).getContract(CHAINCODE);
  return {
    org,
    gateway,
    contract,
    close() {
      gateway.close();
      client.close();
    },
  };
}

export interface SubmitOutcome {
  ok: boolean;
  txId?: string;
  blockNumber?: string;
  status?: number;
  ms: number;
  error?: string;
}

/** Submit `put(key, value)` and wait for its commit status, with an overall deadline. Never throws. */
export async function submitPut(c: Connection, key: string, value: string, commitDeadlineMs = 60_000): Promise<SubmitOutcome> {
  const t0 = performance.now();
  try {
    const commit = await c.contract.submitAsync("put", { arguments: [key, value] });
    const txId = commit.getTransactionId();
    const status = await commit.getStatus({ deadline: Date.now() + commitDeadlineMs });
    const ms = performance.now() - t0;
    return {
      ok: status.successful,
      txId,
      blockNumber: status.blockNumber.toString(),
      status: status.code,
      ms,
      ...(status.successful ? {} : { error: `transaction not valid: code ${status.code}` }),
    };
  } catch (e) {
    return { ok: false, ms: performance.now() - t0, error: describeError(e) };
  }
}

export interface EvaluateOutcome {
  ok: boolean;
  value?: string;
  ms: number;
  error?: string;
}

export async function evaluate(c: Connection, fn: string, args: string[] = []): Promise<EvaluateOutcome> {
  const t0 = performance.now();
  try {
    const bytes = await c.contract.evaluateTransaction(fn, ...args);
    return { ok: true, value: new TextDecoder().decode(bytes), ms: performance.now() - t0 };
  } catch (e) {
    return { ok: false, ms: performance.now() - t0, error: describeError(e) };
  }
}

/** A gateway error's message plus its per-peer details (where the chaincode's own error message appears). */
export function describeError(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const details = (e as { details?: { address?: string; message?: string }[] }).details;
  const parts = [`${e.name}: ${e.message}`];
  for (const d of details ?? []) parts.push(`[${d.address ?? "?"}] ${d.message ?? ""}`);
  return parts.join(" | ");
}
