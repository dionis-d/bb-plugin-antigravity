// Stdio entry point for the repository's BB provider bridge.
import { createInterface } from 'node:readline';
import { experimental_providerBridge as bridge } from '../host.ts';

bridge.start();
for await (const line of createInterface({ input: process.stdin })) bridge.handleLine(line);
await bridge.onClose?.();
