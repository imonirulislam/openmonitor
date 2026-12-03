"use client";

import {
  Button,
  FormCard,
  FormCardContent,
  FormCardDescription,
  FormCardFooter,
  FormCardFooterInfo,
  FormCardHeader,
  FormCardTitle,
  Input,
  Label,
} from "@openmonitor/ui";
import { LIMITS } from "@openmonitor/validators";
import { useActionState } from "react";
import { ProbeTokenReveal } from "~/components/probe-token-reveal";
import { createProbeLocation } from "~/lib/actions/probe-locations";

export function CreateProbeLocationForm({ operator }: { operator: boolean }) {
  const [state, action, pending] = useActionState(createProbeLocation, null);

  return (
    <div className="flex flex-col gap-4">
      <ProbeTokenReveal state={state} />
      <FormCard>
        <form action={action}>
          <FormCardHeader>
            <FormCardTitle>Add a location</FormCardTitle>
            <FormCardDescription>
              Deploy a checker with the generated token to start probing from a new region.
            </FormCardDescription>
          </FormCardHeader>
          <FormCardContent>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="name">Name</Label>
                <Input
                  id="name"
                  name="name"
                  required
                  maxLength={LIMITS.probeLocationName}
                  placeholder="EU West (Frankfurt)"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="region">Region</Label>
                <Input
                  id="region"
                  name="region"
                  required
                  placeholder="eu-west"
                  pattern="[a-z0-9\-]+"
                  maxLength={LIMITS.region}
                />
                <p className="text-muted-foreground text-xs">
                  Lowercase, numbers and dashes. Stored on every probe result.
                </p>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="provider">Provider</Label>
                <Input
                  id="provider"
                  name="provider"
                  placeholder="contabo"
                  maxLength={LIMITS.provider}
                />
                <p className="text-muted-foreground text-xs">
                  Optional. Left blank, a known region code is labelled with its usual host — which
                  is wrong for your own box reusing that code.
                </p>
              </div>
            </div>
            {operator ? (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" name="shared" className="mt-0.5" />
                <span>
                  Shared across all workspaces
                  <span className="block text-muted-foreground text-xs">
                    Part of this deployment's fleet, selectable by every workspace. Leave unticked
                    for a location only this workspace can see.
                  </span>
                </span>
              </label>
            ) : null}
          </FormCardContent>
          <FormCardFooter>
            <FormCardFooterInfo>
              {operator
                ? "The token is shown once, on creation."
                : "Private to this workspace. The token is shown once, on creation."}
            </FormCardFooterInfo>
            <Button type="submit" disabled={pending}>
              Create location
            </Button>
          </FormCardFooter>
        </form>
      </FormCard>
    </div>
  );
}
