/**
 * Whether this server is about to stop. `ktrader-web leave` (deploy/aws/ktrader-web.sh) puts the
 * file there, in the container's own /tmp, so a new container never has it. The load balancer's
 * health check then fails while everybody else is still answered, and new requests go to the other
 * server before this one closes its port. Without that they meet a closed port: 502.
 */
import { existsSync } from "node:fs"

/** The same path stands in ktrader-web.sh. deploy/deploy.test.ts compares the two. */
export const LEAVING_FILE = "/tmp/ktrader-leaving"

/** How AWS's load balancer names itself when it checks a server. */
const CHECKER = "ELB-HealthChecker/"

export const tellsToLeave = (
  userAgent: string | null,
  exists: (path: string) => boolean = existsSync
): boolean => userAgent?.startsWith(CHECKER) === true && exists(LEAVING_FILE)
