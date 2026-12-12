declare module "#adapter" {
  export function createHost(): import("./host").Host | Promise<import("./host").Host>;
}
