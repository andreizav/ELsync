// `node --conditions=@elsync/source --import ./test/e2e/register-swc.mjs <entry.ts>`
import { register } from 'node:module';

register('./swc-hooks.mjs', import.meta.url);
