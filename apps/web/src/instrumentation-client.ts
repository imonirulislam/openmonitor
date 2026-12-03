import { config } from "zod/v4/core";

// Zod 4 probes `new Function` on its first object parse; our CSP reports that as a violation even though Zod catches it.
config({ jitless: true });
