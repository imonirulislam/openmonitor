import { SectionGroupTitle, Separator } from "@openmonitor/ui";
import type { ReactNode } from "react";
import { SettingsTabs } from "~/components/settings-tabs";
import { isOperator } from "~/lib/operator";
import { getCurrentWorkspace } from "~/lib/workspace";

export default async function SettingsLayout({ children }: { children: ReactNode }) {
  const ws = await getCurrentWorkspace();
  return (
    <div className="flex flex-col gap-6">
      <header>
        <SectionGroupTitle>Settings</SectionGroupTitle>
        <p className="mt-1 text-muted-foreground text-sm">
          Workspace, members, and account preferences.
        </p>
      </header>
      <SettingsTabs isOperator={isOperator(ws.email)} />
      <Separator />
      {children}
    </div>
  );
}
