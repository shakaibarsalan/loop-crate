import type { InferEnv, UnwrapConfig } from "cf/config";
import type config from "../cloudflare.config.ts";

type FromConfig = InferEnv<UnwrapConfig<typeof config>["worker"]>;

declare global {
  /** What the Worker can reach. Comes from cloudflare.config.ts, so there is no second list to keep up to date. */
  interface Env extends FromConfig {}

  namespace Cloudflare {
    interface Env extends FromConfig {}
    interface GlobalProps {
      mainModule: typeof import("./index.ts");
    }
  }
}
