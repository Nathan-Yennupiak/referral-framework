import { HelloContract } from "./hello.js";

export { HelloContract };
// fabric-chaincode-node loads this module and serves the contracts listed here.
export const contracts = [HelloContract];
