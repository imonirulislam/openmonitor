"use client";

import { Badge, Button } from "@openmonitor/ui";
import type { ColumnDef } from "@tanstack/react-table";
import { TrashIcon } from "lucide-react";
import { ChannelSheet } from "./channel-sheet";
import type { PickerItem } from "./checkbox-picker";
import { DataTable } from "./data-table";

export type ChannelRow = {
  id: string;
  name: string;
  type: string;
  enabled: boolean;
  /** Names of the monitors subscribed, for the Monitors column. */
  monitorNames: string[];
  subscribed: string[];
};

export function ChannelsTable({
  rows,
  monitors,
  actions,
}: {
  rows: ChannelRow[];
  monitors: PickerItem[];
  /** Null for viewers: no edit or delete controls are rendered. */
  actions: {
    update: (formData: FormData) => void | Promise<void>;
    remove: (id: string) => Promise<void>;
  } | null;
}) {
  const columns: ColumnDef<ChannelRow>[] = [
    {
      accessorKey: "name",
      header: "Name",
      cell: ({ row }) => <span className="font-medium">{row.original.name}</span>,
    },
    {
      accessorKey: "type",
      header: "Type",
      cell: ({ row }) => (
        <span className="font-mono text-muted-foreground text-xs">{row.original.type}</span>
      ),
    },
    {
      accessorKey: "enabled",
      header: "Status",
      cell: ({ row }) => (
        <Badge variant={row.original.enabled ? "success" : "outline"}>
          {row.original.enabled ? "enabled" : "disabled"}
        </Badge>
      ),
    },
    {
      id: "monitors",
      header: "Monitors",
      enableSorting: false,
      cell: ({ row }) =>
        row.original.monitorNames.length === 0 ? (
          <span className="text-muted-foreground text-xs">none — posts nothing</span>
        ) : (
          <span className="flex flex-wrap gap-1">
            {row.original.monitorNames.map((n) => (
              <Badge key={n} variant="outline">
                {n}
              </Badge>
            ))}
          </span>
        ),
    },
    ...(actions
      ? [
          {
            id: "actions",
            header: "",
            enableSorting: false,
            cell: ({ row }) => (
              <div className="flex items-center justify-end gap-1">
                <ChannelSheet
                  action={actions.update}
                  channel={{
                    id: row.original.id,
                    name: row.original.name,
                    enabled: row.original.enabled,
                  }}
                  monitors={monitors}
                  subscribed={row.original.subscribed}
                />
                <form action={actions.remove.bind(null, row.original.id)}>
                  <Button variant="ghost" size="icon" type="submit" aria-label="Delete">
                    <TrashIcon />
                  </Button>
                </form>
              </div>
            ),
          } satisfies ColumnDef<ChannelRow>,
        ]
      : []),
  ];

  return (
    <DataTable
      data={rows}
      columns={columns}
      searchFields={["name"]}
      filterPlaceholder="Filter channels…"
      emptyMessage={actions ? "No channels yet. Add one above." : "No channels yet."}
      paramScope="ch"
    />
  );
}
