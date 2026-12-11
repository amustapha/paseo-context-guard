import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  archiveAgentRpc,
  cancelQueuedActionRpc,
  compactAgentRpc,
  compactAllRpc,
  handoffAllRpc,
  handoffAndArchiveRpc,
  resetCounterRpc,
  snapshotRpc,
  type BulkScope,
  type ContextGuardSnapshot,
} from "../shared/contracts.js";

export const SNAPSHOT_QUERY_KEY = ["context-guard", "snapshot"] as const;
const POLL_INTERVAL_MS = 15_000;

export function useContextGuardSnapshot() {
  const fetchSnapshot = useRpc(snapshotRpc);
  return useQuery<ContextGuardSnapshot>({
    queryKey: SNAPSHOT_QUERY_KEY,
    queryFn: () => fetchSnapshot({}),
    refetchInterval: POLL_INTERVAL_MS,
    staleTime: 5_000,
  });
}

export function useContextGuardActions() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const runCompact = useRpc(compactAgentRpc);
  const runArchive = useRpc(archiveAgentRpc);
  const runHandoff = useRpc(handoffAndArchiveRpc);
  const runCancelQueued = useRpc(cancelQueuedActionRpc);
  const runCompactAll = useRpc(compactAllRpc);
  const runHandoffAll = useRpc(handoffAllRpc);
  const runReset = useRpc(resetCounterRpc);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: SNAPSHOT_QUERY_KEY });
  };

  const compact = useMutation({
    mutationFn: (agentId: string) => runCompact({ agentId }),
    onSuccess: (res) => {
      toast.show(res.message, { variant: res.ok ? (res.queued ? "info" : "success") : "warning" });
      invalidate();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to compact agent.");
    },
  });

  const handoffAndArchive = useMutation({
    mutationFn: (agentId: string) => runHandoff({ agentId }),
    onSuccess: (res) => {
      toast.show(res.message, { variant: res.ok ? (res.queued ? "info" : "success") : "warning" });
      invalidate();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to hand off and archive agent.");
    },
  });

  const cancelQueued = useMutation({
    mutationFn: (agentId: string) => runCancelQueued({ agentId }),
    onSuccess: (res) => {
      toast.show(res.message, { variant: "info" });
      invalidate();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to cancel queued action.");
    },
  });

  const compactAll = useMutation({
    mutationFn: (input: { scope?: BulkScope; workspaceId?: string } = {}) =>
      runCompactAll({ scope: input.scope ?? "attention", workspaceId: input.workspaceId }),
    onSuccess: (res) => {
      toast.show(res.message, { variant: res.ok ? "success" : "warning" });
      invalidate();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to compact flagged agents.");
    },
  });

  const handoffAll = useMutation({
    mutationFn: (input: { scope?: BulkScope; workspaceId?: string } = {}) =>
      runHandoffAll({ scope: input.scope ?? "attention", workspaceId: input.workspaceId }),
    onSuccess: (res) => {
      toast.show(res.message, { variant: res.ok ? "success" : "warning" });
      invalidate();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to hand off flagged agents.");
    },
  });

  const archive = useMutation({
    mutationFn: (agentId: string) => runArchive({ agentId }),
    onSuccess: () => {
      toast.show("Agent archived.", { variant: "success" });
      invalidate();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to archive agent.");
    },
  });

  const reset = useMutation({
    mutationFn: (agentId: string) => runReset({ agentId }),
    onSuccess: () => {
      toast.show("Counter reset.", { variant: "info" });
      invalidate();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to reset counter.");
    },
  });

  return {
    compact,
    handoffAndArchive,
    cancelQueued,
    compactAll,
    handoffAll,
    archive,
    reset,
  };
}
