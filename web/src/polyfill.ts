// @solana/web3.js expects Node's Buffer as a global. This file must be the
// first import in main.tsx so it runs before any Solana code loads.
import { Buffer } from "buffer";
(globalThis as any).Buffer ??= Buffer;
