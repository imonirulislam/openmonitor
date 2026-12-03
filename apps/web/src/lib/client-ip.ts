import { clientIpFromHeaders } from "@openmonitor/auth/providers";
import { headers } from "next/headers";

/** For rate-limit keys. The trusted-proxy assumption is documented on clientIpFromHeaders. */
export async function clientIp(): Promise<string> {
  return clientIpFromHeaders(await headers());
}
