import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api.ts";
import { useMe } from "../pages/ai.tsx";
import { Button, ErrorBanner, Field, FormActions, LinkButton, Reveal, Textarea } from "./ui.tsx";

type Reviewable = {
  id: string;
  reviewStatus: "pending" | "approved" | "declined";
  reviewNote?: string | null;
  submittedBy?: string | null;
  canReview?: boolean;
  canEdit?: boolean;
  isAuthor?: boolean;
};

/**
 * The review state of a submitted use case or artifact, at the top of its page:
 * approve or decline for its reviewers, where it stands for everyone else.
 * Approved records show nothing.
 */
export function ReviewPanel({ kind, record, path, editTo }: { kind: "use case" | "artifact"; record: Reviewable; path: string; editTo: string }) {
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const decide = useMutation({
    mutationFn: (decision: "approve" | "decline") => api.post(`${path}/review`, { decision, note }),
    onSuccess: () => qc.invalidateQueries(),
  });
  const reviewers = kind === "artifact" ? "an owner of its platform or an admin" : "an owner of a linked system or an admin";
  const by = record.submittedBy ? `Submitted by ${record.submittedBy}.` : "";

  if (record.reviewStatus === "approved") return null;

  if (record.reviewStatus === "declined") {
    return (
      <section aria-label="Review" className="mb-6 rounded-lg border border-red-200 bg-red-50 p-4 text-sm">
        <h2 className="font-medium text-red-800">Declined</h2>
        <p className="mt-1 text-stone-700">{record.reviewNote ? `Reason: ${record.reviewNote}` : "The reviewer didn't give a reason."}</p>
        {record.isAuthor && record.canEdit && (
          <div className="mt-3">
            <LinkButton to={editTo} variant="secondary">
              Change and resubmit
            </LinkButton>
          </div>
        )}
      </section>
    );
  }

  if (!record.canReview) {
    return (
      <section aria-label="Review" className="mb-6 rounded-lg border border-sky-200 bg-sky-50 p-4 text-sm">
        <h2 className="font-medium text-sky-800">Waiting for review</h2>
        <p className="mt-1 text-stone-700">
          {by} It becomes part of the catalog once {reviewers} approves it.
        </p>
      </section>
    );
  }

  return (
    <section aria-label="Review" className="mb-6 rounded-lg border border-sky-200 bg-sky-50 p-4 text-sm">
      <h2 className="font-medium text-sky-800">Waiting for your review</h2>
      <p className="mt-1 text-stone-700">
        {by} Approve it to add it to the catalog, or decline it with a reason they can act on.
      </p>
      <ErrorBanner error={decide.error} />
      <div className="mt-3 flex flex-wrap items-start gap-2">
        <Button disabled={decide.isPending} onClick={() => decide.mutate("approve")}>
          Approve
        </Button>
        <Reveal label="Decline" className="basis-full">
          {(close) => (
            <form
              className="w-full max-w-lg space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                decide.mutate("decline", { onSuccess: close });
              }}
            >
              <Field label="Reason" hint={`${record.submittedBy ?? "The author"} will see this and can change the ${kind} and resubmit it.`}>
                <Textarea required rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
              </Field>
              <FormActions
                label="Decline"
                saving={decide.isPending}
                onCancel={() => {
                  setNote("");
                  close();
                }}
              />
            </form>
          )}
        </Reveal>
      </div>
    </section>
  );
}

/** True when the caller's new submission touching these systems will be approved straight away. */
export function useApprovesDirectly(systemIds: string[]) {
  const me = useMe().data;
  if (!me) return true;
  return me.isAdmin || systemIds.some((id) => me.ownedSystemIds.includes(id));
}

/** A line under a submission form saying it will be reviewed. */
export function ReviewNotice({ kind }: { kind: "use case" | "artifact" }) {
  return (
    <p className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-800">
      {kind === "artifact"
        ? "An owner of the platform (or an admin, if it has none) will review this before it's added to the catalog."
        : "An owner of a linked system (or an admin, if none are linked) will review this before it's added to the catalog."}
    </p>
  );
}
