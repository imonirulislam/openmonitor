import { ApiClient } from "@openmonitor/api-client";
import { runtimeEnv } from "./runtime-env";

let cached: ApiClient | undefined;

export function api(): ApiClient {
  if (!cached) {
    const baseUrl = runtimeEnv("API_URL") ?? runtimeEnv("NEXT_PUBLIC_API_URL");
    if (!baseUrl) throw new Error("API_URL or NEXT_PUBLIC_API_URL must be set");
    cached = new ApiClient({ baseUrl });
  }
  return cached;
}
