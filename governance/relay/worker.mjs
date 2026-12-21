import { pairClass } from "../cla-worker.mjs";
import { githubPeers } from "../cla-peer.mjs";
export { default } from "../cla-worker.mjs";
export class ProductionPair extends pairClass(githubPeers, false) {}
