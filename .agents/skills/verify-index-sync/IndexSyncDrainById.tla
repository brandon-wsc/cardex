---- MODULE IndexSyncDrainById ----
\* IndexSync with the drain action edited. The drain drops queued_at:
\*
\*   DELETE FROM search_index_dirty WHERE doc_id = ?
\*
\* (or WHERE doc_kind = ? AND doc_id = ?, which is the same statement while
\* Kinds is a singleton). Against PRIMARY KEY (doc_kind, doc_id) that
\* deletes whatever row sits under the key, including a re-mark stamped
\* after the snapshot. The swept half keeps its floor. The mark-dependent
\* half loses it.
\*
\* TLC finds two violations, and they share a trace:
\*   - remark-wiped: the replacement gen is in landed, in neither marks
\*     nor classified. The shortest such trace re-inserts the doc, so the
\*     drain wipes a live doc's mark.
\*   - orphan-vector: the doc is absent, the vector is gone, and the mark
\*     that would have named it was deleted with the older one
\* Converged fails on the remark-wiped trace. The wiped re-insert leaves a
\* quiescent state whose index does not match D1, which is the same lost
\* mark read at quiescence, not a third harm and not a modeling error.
EXTENDS Integers, FiniteSets, TLC

CONSTANTS Docs, Kinds, Appliers, MaxRuns, MaxGen, MaxMarks

ASSUME MaxMarks = 1 /\ MaxRuns = 1 /\ MaxGen >= 1 /\ Cardinality(Docs) = 1

Doc == CHOOSE d \in Docs : TRUE

VARIABLES live, index, marks, nextGen, landed, replaced, classified, orphaned,
          floorDebt, appliedGen, pc, snap, snapLive, applierPc

vars == <<live, index, marks, nextGen, landed, replaced, classified, orphaned,
          floorDebt, appliedGen, pc, snap, snapLive, applierPc>>

Init ==
  /\ live       = [d \in Docs |-> FALSE]
  /\ index      = [d \in Docs |-> TRUE]
  /\ marks      = [d \in Docs |-> 1]
  /\ nextGen    = 2
  /\ landed     = [d \in Docs |-> {1}]
  /\ replaced   = [d \in Docs |-> {}]
  /\ classified = [d \in Docs |-> {}]
  /\ orphaned   = [d \in Docs |-> FALSE]
  /\ floorDebt  = [d \in Docs |-> FALSE]
  /\ appliedGen = [a \in Appliers |-> 0]
  /\ pc         = "idle"
  /\ snap       = [d \in Docs |-> "none"]
  /\ snapLive   = [d \in Docs |-> FALSE]
  /\ applierPc  = [a \in Appliers |-> "idle"]

Apply(a, present) ==
  /\ applierPc[a] = "idle"
  /\ nextGen <= MaxGen
  /\ LET g == nextGen IN
       /\ marks'      = [marks EXCEPT ![Doc] = g]
       /\ live'       = [live  EXCEPT ![Doc] = present]
       /\ landed'     = [landed EXCEPT ![Doc] = @ \union {g}]
       /\ replaced'   = [replaced EXCEPT ![Doc] =
                           IF marks[Doc] = "none" THEN @ ELSE @ \union {marks[Doc]}]
       /\ nextGen'    = nextGen + 1
       /\ appliedGen' = [appliedGen EXCEPT ![a] = g]
       /\ applierPc'  = [applierPc EXCEPT ![a] = "landed"]
  /\ UNCHANGED <<index, classified, orphaned, floorDebt, pc, snap, snapLive>>

\* A fact write that never touched dirtyMarkStatements. Only live = TRUE
\* is taken: a mark-less delete has no floor, since nothing can name the
\* vector of a doc the index cannot list.
AdHocWrite ==
  /\ ~ live[Doc]
  /\ live'      = [live EXCEPT ![Doc] = TRUE]
  /\ floorDebt' = [floorDebt EXCEPT ![Doc] = TRUE]
  /\ UNCHANGED <<index, marks, nextGen, landed, replaced, classified,
                 orphaned, appliedGen, pc, snap, snapLive, applierPc>>

SnapshotDirty ==
  /\ pc = "idle"
  /\ snap' = marks
  /\ pc'   = "reading"
  /\ UNCHANGED <<live, index, marks, nextGen, landed, replaced, classified,
                 orphaned, floorDebt, appliedGen, snapLive, applierPc>>

SnapshotLive ==
  /\ pc = "reading"
  /\ snapLive' = live
  /\ pc'       = "snapshotted"
  /\ UNCHANGED <<live, index, marks, nextGen, landed, replaced, classified,
                 orphaned, floorDebt, appliedGen, snap, applierPc>>

DeleteGone ==
  /\ pc = "snapshotted"
  /\ LET g == snap[Doc] IN
       index' = [index EXCEPT ![Doc] =
                   IF g # "none" /\ (~ snapLive[Doc]) THEN FALSE ELSE index[Doc]]
  /\ pc' = "deleted"
  /\ UNCHANGED <<live, marks, nextGen, landed, replaced, classified,
                 orphaned, floorDebt, appliedGen, snap, snapLive, applierPc>>

Sweep ==
  /\ pc = "deleted"
  /\ index' = [index EXCEPT ![Doc] = IF snapLive[Doc] THEN TRUE ELSE index[Doc]]
  /\ floorDebt' = [floorDebt EXCEPT ![Doc] =
                     IF live[Doc] = snapLive[Doc] THEN FALSE ELSE floorDebt[Doc]]
  /\ pc' = "swept"
  /\ UNCHANGED <<live, marks, nextGen, landed, replaced, classified,
                 orphaned, appliedGen, snap, snapLive, applierPc>>

\* The regression. removed is any row under the key, not the snapshotted
\* generation. orphaned latches only when the row removed was a generation
\* this run did not snapshot, the doc is absent, and the vector is already
\* gone. A re-mark that left the doc present does not latch: the next
\* tick's sweep repairs a live doc with no mark at all.
DrainById ==
  /\ pc = "swept"
  /\ LET g == snap[Doc]
         removed == g # "none" /\ marks[Doc] # "none"
     IN /\ marks' = [marks EXCEPT ![Doc] = IF removed THEN "none" ELSE marks[Doc]]
        /\ classified' = [classified EXCEPT ![Doc] =
                            IF g # "none" THEN @ \union {g} ELSE @]
        /\ orphaned' = [orphaned EXCEPT ![Doc] =
             IF removed /\ marks[Doc] # g /\ (~ live[Doc]) /\ (~ index[Doc])
             THEN TRUE ELSE orphaned[Doc]]
  /\ pc' = "idle"
  /\ UNCHANGED <<live, index, nextGen, landed, replaced,
                 floorDebt, appliedGen, snap, snapLive, applierPc>>

Next ==
  \/ \E a \in Appliers : Apply(a, TRUE) \/ Apply(a, FALSE)
  \/ AdHocWrite
  \/ SnapshotDirty
  \/ SnapshotLive
  \/ DeleteGone
  \/ Sweep
  \/ DrainById

Spec == Init /\ [][Next]_vars

MarkNotLost ==
  \A d \in Docs :
    \A g \in landed[d] :
      g \in classified[d] \/ g \in replaced[d] \/ marks[d] = g

DeleteObserved ==
  \A d \in Docs :
    (~ orphaned[d]) /\ (index[d] /\ (~ live[d]) => marks[d] # "none" \/ pc # "idle")

\* Does not hold under DrainById. The lost mark ends quiescent with the
\* index out of step with D1 — on the remark-wiped trace a live doc is
\* left with no vector, and on the orphan trace a dead doc keeps one.
\* floorDebt marks an unmarked write as work still owed, so quiescence
\* does not count a state whose debt stands. Checked so a reader can see
\* it fail, not so a pass is required.
Converged ==
  pc = "idle" /\ (\A d \in Docs : marks[d] = "none" /\ ~ floorDebt[d]) =>
    \A d \in Docs : index[d] <=> live[d]

=============================================================================
