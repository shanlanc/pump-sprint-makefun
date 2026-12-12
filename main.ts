// Reserve-climb rider: paper-trades pump.fun bonding curves on the replay, answering each
// hello/batch message with a reply of orders (buy quote_lamports / sell token_amount).
// The grader runs `node /bot/main.ts`; strategy.ts holds the trading logic and
// vendor/makefun-bot.ts is the kit's SDK shim (sdk/ts/makefun-bot.ts), vendored byte for byte
// because the entry must ship everything it runs and the shim speaks the hello/batch/orders
// protocol for us.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
