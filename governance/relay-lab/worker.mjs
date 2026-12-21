import { pairClass } from "../cla-worker.mjs";
import { rehearsalPeers } from "../cla-peer.mjs";
export { default } from "../cla-worker.mjs";
export class Pair extends pairClass(rehearsalPeers, true) {}
