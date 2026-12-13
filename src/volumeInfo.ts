import type { VolumeInfo } from "./host";

// Never forward the offer capability or unrelated confirmation details.
export function displayInfo(info?: VolumeInfo) {
  if (!info) return;
  const { cluster, namespace, claim, canExtend, temporaryClaim } = info;
  return { cluster, namespace, claim, canExtend, temporaryClaim };
}

export function cleanupWarning(name: string, temporaryClaim = false, unknown = false) {
  const status = unknown ? "Cleanup could not be confirmed" : "Cleanup pending";
  return temporaryClaim
    ? `${status}. Check both the Job and PVC named ${name}. Verify the PV still uses Retain before removing the PVC.`
    : `Cleanup pending for Job ${name}. Volume release may be delayed.`;
}
