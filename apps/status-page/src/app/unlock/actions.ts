"use server";

import { NotFoundError, TooManyAttemptsError } from "@openmonitor/api-client";
import { LIMITS } from "@openmonitor/validators";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { api } from "~/lib/api";
import { requestHost, slugOrUndefined } from "~/lib/request-host";
import { isHttpsRequest, unlockCookieName } from "~/lib/unlock-cookie";

const ONE_DAY_SECONDS = 24 * 60 * 60;
const STATIC_ROUTES = new Set(["events", "monitors", "unlock"]);

/**
 * Submit a status-page password. On success, set the unlock cookie and bounce
 * back to the page. On failure, redirect back to /unlock with an error code.
 *
 * The host comes from the request and the slugs are re-validated: every part of
 * the redirect target and the cookie name is otherwise the visitor's to choose.
 */
export async function submitUnlock(formData: FormData) {
  const workspace = slugOrUndefined(formData.get("workspace"));
  const page = slugOrUndefined(formData.get("page"));
  const host = await requestHost();
  const password = String(formData.get("password") ?? "");

  const params = new URLSearchParams();
  if (workspace) params.set("workspace", workspace);
  if (page) params.set("page", page);
  const fail = (code: "1" | "2"): never => {
    params.set("error", code);
    return redirect(`/unlock?${params.toString()}`);
  };

  if (password.length === 0 || password.length > LIMITS.passwordMax) return fail("1");

  const result = await api()
    .unlockPage({ workspace, page, host, password })
    .catch((err: unknown) => {
      if (err instanceof TooManyAttemptsError) return fail("2");
      if (err instanceof NotFoundError) return fail("1");
      throw err;
    });
  if (!result) return fail("1");

  if (result.protected && result.token) {
    const cookieStore = await cookies();
    cookieStore.set(await unlockCookieName({ workspace, page, host }), result.token, {
      httpOnly: true,
      sameSite: "lax",
      secure: await isHttpsRequest(),
      path: "/",
      maxAge: ONE_DAY_SECONDS,
    });
  }

  if (workspace && page) redirect(`/${workspace}/${page}`);
  if (page && !STATIC_ROUTES.has(page)) redirect(`/${page}`);
  redirect("/");
}
