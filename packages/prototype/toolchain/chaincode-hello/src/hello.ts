// M5a toolchain proof: a trivial chaincode (Fabric's name for a smart contract). It proves that TypeScript chaincode
// builds, installs and runs on this machine. It is not part of the prototype and holds no referral data.
//
// Deterministic, as all our chaincode must be (SPEC.md Section 10.2): no clock, no randomness, no external calls.
// No decorators: fabric-contract-api exposes every public method of a Contract as a transaction function.
import { Contract, type Context } from "fabric-contract-api";

const KEY = /^[A-Za-z0-9._:-]{1,64}$/;
const VALUE = /^[\x20-\x7e]{1,256}$/;

export class HelloContract extends Contract {
  constructor() {
    super("hello");
  }

  /** Write `value` under `key`. Both must be short printable ASCII, so nothing else can be stored. */
  async put(ctx: Context, key: string, value: string): Promise<void> {
    if (!KEY.test(key)) throw new Error(`invalid key: ${JSON.stringify(key)}`);
    if (!VALUE.test(value)) throw new Error("invalid value: printable ASCII, 1 to 256 characters");
    await ctx.stub.putState(key, Buffer.from(value, "utf8"));
  }

  /** Read the value under `key`; an error, not an empty answer, if there is none. */
  async get(ctx: Context, key: string): Promise<string> {
    if (!KEY.test(key)) throw new Error(`invalid key: ${JSON.stringify(key)}`);
    const bytes = await ctx.stub.getState(key);
    if (bytes.length === 0) throw new Error(`no value for key ${key}`);
    return Buffer.from(bytes).toString("utf8");
  }

  /** The caller's MSP ID (its organisation), as the peer saw it: proves identity reaches the chaincode. */
  async whoami(ctx: Context): Promise<string> {
    return ctx.clientIdentity.getMSPID();
  }
}
