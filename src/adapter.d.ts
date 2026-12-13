declare module "#adapter" {
  export function receiveVolume(): Promise<{
    host: import("./host").Host;
    ticket: string;
  }>;
  export function createHost():
    import("./host").Host | Promise<import("./host").Host>;
}
